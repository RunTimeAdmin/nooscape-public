import { and, desc, eq, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { agentDirectoryEntries, agentRegistrationClaims, ingestionSources, type IngestionSource } from "../drizzle/schema";
import { decodeAgentWallet } from "./agentWallet";
import { readTokenUrisFromChain, sourceMatchesChain } from "./chainNames";
import { agentIdOfKey } from "./chainNamesCore";
import { directoryVisibilityCondition, getDb, requireDb } from "./db";
import { isMissingTable } from "./driverErrors";
import { assertPublicHostname } from "./ingestion/a2a";
import { decodeAggregate3, MULTICALL3 } from "./ingestion/bscMulticall";
import { ARC_CHAIN, BASE_CHAIN, CELO_CHAIN, erc8004ChainOn, ETHEREUM_CHAIN, GNOSIS_CHAIN, MONAD_CHAIN, type Erc8004Chain } from "./ingestion/erc8004Chains";
import { callRpc, Erc8004RpcBusyError, Erc8004RpcHttpError, resolveRpcUrl } from "./ingestion/erc8004Rpc";
import { createRegistrationFileReader, RESOLUTION_FAILED_MAX_ATTEMPTS, type RegistrationFileResult, type RegistrationUriKind } from "./ingestion/registrationFetch";
import {
  CLAIMS_MULTICALL_READS,
  encodeAgentWalletMulticall,
  inlineRegistrationText,
  parseDeclared,
  parseRegistrationClaims,
  pickClaimReads,
  type ChainWallet,
} from "./registrationClaims";
import { NAMES_INTERVAL_MS, NAMES_TICK_LIMIT_MS } from "./robinhoodNames";
import { entryUriFacts, NAME_RETRY_AFTER_MS } from "./robinhoodNamesCore";
import { stepIntervalGateMs } from "./stepInterval";

/**
 * The claims step of the worker (docs/approvals/2026-12-09-registration-claims.md). For the listed entries on Base, Arc, Ethereum, Monad,
 * Gnosis and Celo it reads the registration file behind each entry's link and keeps what the file claims for this chain (the numeric ids it
 * gives for the registry, the wallets it names), with the wallet the registry holds, in `agent_registration_claims`. In each run:
 *
 *  1. The chain. The first chain in `CLAIM_CHAINS` (the small ones first, as the operator asked) that is on, has an approved source and has
 *     entries due. Due: never read, read from another link, read more than 30 days ago, or a failed try at least 6 hours old and not yet at
 *     its limit. Never read first, then the newest id.
 *  2. The links, from the chain: `tokenURI` for at most `maxPerRun` entries, in Multicall3 calls of 16 at the finalized block on the chain's
 *     own node, one attempt. A link counts only when its hash is the one the registry row recorded. A throttled node pauses the chain's
 *     reads for 2 hours, any other failure for 30 minutes.
 *  3. The files. An inline link is read where it is. A web or ipfs link is read through the same reader and manners as the name steps,
 *     at most `maxPerRun` a run and at most `maxPerHost` from one web host, one at a time, until the time is up.
 *  4. The wallet. For the files that name a wallet, `getAgentWallet` in Multicall3 calls of 16 at the latest block.
 *
 * Nothing is kept from a file but the claims and what it says about its own agent (its description, services and x402 support, cleaned and
 * cut: `parseDeclared`), and nothing here makes them a score or a verdict. The step never throws, asks the database
 * before it asks anyone, and a failure is one log line; with the table missing it does nothing and says nothing.
 */

/** The chains, small ones first (listed on 2026-12-08: Gnosis 47, Monad 149, Arc 601, Celo 690, Ethereum 5,250, Base 9,449). */
export const CLAIM_CHAINS: readonly Erc8004Chain[] = [GNOSIS_CHAIN, MONAD_CHAIN, ARC_CHAIN, CELO_CHAIN, ETHEREUM_CHAIN, BASE_CHAIN];
export const CLAIMS_MAX_PER_RUN = 32;
export const CLAIMS_MAX_PER_HOST = 6;
/** A file that was read is read again after this long. */
export const CLAIMS_REREAD_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
// shortcut: files are read one at a time, so a run of 32 slow links stops at the budget and leaves the rest due; read a few at once if the first full read runs past about 14 days.
const CLAIMS_BUDGET_MS = 45_000;
const CHAIN_BACKOFF_MS = 2 * 60 * 60 * 1000;
const CHAIN_SHORT_BACKOFF_MS = 30 * 60 * 1000;

export type ClaimsDeps = {
  now: () => number;
  chains: readonly Erc8004Chain[];
  features?: string;
  budgetMs: number;
  maxPerRun: number;
  maxPerHost: number;
  intervalMs: number;
  /** The `tokenURI` of each id, or null where the read failed, in order; null for an answer of the wrong shape. Tests replace it. */
  readUris?: (chain: Erc8004Chain, source: IngestionSource, ids: string[]) => Promise<Array<string | null> | null>;
  /** What the registry answers to `getAgentWallet` for each id, in order. Tests replace it. */
  readWallets?: (chain: Erc8004Chain, source: IngestionSource, ids: string[]) => Promise<ChainWallet[]>;
  /** Reads one file. Tests replace it; by default it is the shared file reader. */
  readFile?: (uri: string, kind: RegistrationUriKind) => Promise<RegistrationFileResult>;
};

type Tally = { due: number; read: number; notRegistration: number; gone: number; failed: number; walletsRead: number; stoppedBy: string | null; chainRead: string | null };

export type ClaimsResult =
  | { state: "busy" | "idle" | "unavailable" | "no_source" | "too_late" | "nothing_due" }
  | ({ state: "completed"; chain: string; ms: number } & Tally);

let running = false;
let lastStartedAt = 0;
const chainPausedUntil = new Map<string, number>();

/** Forgets when the step last ran and any pause of the chain reads, as a start of the app does (tests). */
export function resetRegistrationClaimsClock() {
  lastStartedAt = 0;
  chainPausedUntil.clear();
}

const logFailure = (message: string) => console.error(JSON.stringify({ event: "nooscape_registration_claims_failed", message: message.slice(0, 400) }));

/** `getAgentWallet` for each id, in Multicall3 calls of 16 at the latest block, on the chain's own node. A read that failed is not_read. */
export async function readWalletsFromChain(chain: Erc8004Chain, source: IngestionSource, ids: string[], call: typeof callRpc = callRpc): Promise<ChainWallet[]> {
  const url = resolveRpcUrl(chain, source.allowedHostname);
  await assertPublicHostname(source.allowedHostname);
  const oneAttempt: Erc8004Chain = { ...chain, rpc: { ...chain.rpc, backoffMs: [] } };
  const out: ChainWallet[] = [];
  for (let start = 0; start < ids.length; start += CLAIMS_MULTICALL_READS) {
    const chunk = ids.slice(start, start + CLAIMS_MULTICALL_READS);
    const answer = await call(oneAttempt, "eth_call", [{ to: MULTICALL3, data: encodeAgentWalletMulticall(chunk, chain.identityRegistry) }, "latest"], { url });
    const results = decodeAggregate3(answer, chunk.length);
    chunk.forEach((_, index) => {
      const result = results?.[index];
      const decoded = result?.success ? decodeAgentWallet(result.returnData) : { kind: "bad" as const };
      out.push(decoded.kind === "wallet" ? { status: "held", wallet: decoded.address } : decoded.kind === "none" ? { status: "none" } : { status: "not_read" });
    });
  }
  return out;
}

async function readUrisInChunks(deps: ClaimsDeps, chain: Erc8004Chain, source: IngestionSource, ids: string[]): Promise<Array<string | null> | null> {
  const read = deps.readUris ?? readTokenUrisFromChain;
  const out: Array<string | null> = [];
  for (let start = 0; start < ids.length; start += CLAIMS_MULTICALL_READS) {
    const answer = await read(chain, source, ids.slice(start, start + CLAIMS_MULTICALL_READS));
    if (answer === null) return null;
    out.push(...answer);
  }
  return out;
}

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/**
 * The entries of one source due a read, never read first and then the newest id, with the tries their last failure counted. Only entries
 * the directory lists are read (directoryVisibilityCondition, the rule every directory read uses): an entry on a suppressed host or a
 * closed asset is not fetched, whatever its claims row says.
 */
async function dueEntries(db: Db, sourceId: string, started: number, limit: number) {
  const claims = agentRegistrationClaims;
  return db
    .select({ externalKey: agentDirectoryEntries.externalKey, uriHash: agentDirectoryEntries.profileUriHash, status: claims.status, attempts: claims.attempts })
    .from(agentDirectoryEntries)
    .innerJoin(ingestionSources, eq(agentDirectoryEntries.sourceId, ingestionSources.id))
    .leftJoin(claims, and(eq(claims.sourceId, agentDirectoryEntries.sourceId), eq(claims.externalKey, agentDirectoryEntries.externalKey)))
    .where(
      and(
        eq(agentDirectoryEntries.sourceId, sourceId),
        directoryVisibilityCondition(),
        isNotNull(agentDirectoryEntries.profileUriHash),
        or(
          isNull(claims.sourceId),
          ne(claims.uriHash, agentDirectoryEntries.profileUriHash),
          and(ne(claims.status, "failed"), lte(claims.lastAttemptAt, new Date(started - CLAIMS_REREAD_AFTER_MS))),
          and(eq(claims.status, "failed"), lt(claims.attempts, RESOLUTION_FAILED_MAX_ATTEMPTS), lte(claims.lastAttemptAt, new Date(started - NAME_RETRY_AFTER_MS)))
        )
      )
    )
    .orderBy(desc(sql`${claims.sourceId} IS NULL`), sql`CAST(SUBSTRING_INDEX(${agentDirectoryEntries.externalKey}, ':', -1) AS UNSIGNED) DESC`)
    .limit(limit);
}

type Row = typeof agentRegistrationClaims.$inferInsert;

async function save(db: Db, rows: Row[]) {
  for (const row of rows) {
    const { sourceId: _source, externalKey: _key, ...rest } = row;
    await db.insert(agentRegistrationClaims).values(row).onDuplicateKeyUpdate({ set: rest });
  }
}

/** Runs the claims step once. Never throws. */
export async function runRegistrationClaims(overrides: Partial<ClaimsDeps> & { tickStartedAt?: number } = {}): Promise<ClaimsResult> {
  if (running) return { state: "busy" };
  const deps: ClaimsDeps = {
    now: () => Date.now(),
    chains: CLAIM_CHAINS,
    budgetMs: CLAIMS_BUDGET_MS,
    maxPerRun: CLAIMS_MAX_PER_RUN,
    maxPerHost: CLAIMS_MAX_PER_HOST,
    intervalMs: NAMES_INTERVAL_MS,
    ...overrides,
  };
  const started = deps.now();
  if (overrides.tickStartedAt !== undefined && started - overrides.tickStartedAt > NAMES_TICK_LIMIT_MS) return { state: "too_late" };
  if (deps.intervalMs > 0 && lastStartedAt !== 0 && started - lastStartedAt < stepIntervalGateMs(deps.intervalMs)) return { state: "idle" };
  running = true;
  try {
    const database = await getDb();
    if (!database) return { state: "unavailable" };
    const db = requireDb(database);
    let sawSource = false;
    for (const chain of deps.chains) {
      if (!erc8004ChainOn(chain, deps.features)) continue;
      const [source] = await db.select().from(ingestionSources).where(and(eq(ingestionSources.sourceKey, chain.sourceKey), eq(ingestionSources.state, "active"))).limit(1);
      if (!source || !sourceMatchesChain(chain, source)) continue;
      sawSource = true;
      if ((chainPausedUntil.get(chain.chainKey) ?? 0) > started) continue;
      const due = await dueEntries(db, source.id, started, deps.maxPerRun);
      if (due.length === 0) continue;
      lastStartedAt = started;
      const result = await readChain(db, chain, source, due, deps, started);
      if (result.chainRead !== "read" || result.read + result.notRegistration + result.gone + result.failed > 0 || result.walletsRead > 0) {
        console.log(JSON.stringify({ event: "nooscape_registration_claims", chain: chain.chainKey, ...result }));
      }
      return { state: "completed", chain: chain.chainKey, ...result, ms: deps.now() - started };
    }
    return sawSource ? { state: "nothing_due" } : { state: "no_source" };
  } catch (error) {
    if (isMissingTable(error)) return { state: "unavailable" };
    logFailure(error instanceof Error ? error.message : "unknown error");
    return { state: "unavailable" };
  } finally {
    running = false;
  }
}

async function readChain(
  db: Db,
  chain: Erc8004Chain,
  source: IngestionSource,
  due: Array<{ externalKey: string; uriHash: string | null; status: string | null; attempts: number | null }>,
  deps: ClaimsDeps,
  started: number
): Promise<Tally> {
  const tally: Tally = { due: due.length, read: 0, notRegistration: 0, gone: 0, failed: 0, walletsRead: 0, stoppedBy: null, chainRead: null };
  const at = new Date(started);
  const base = (entry: (typeof due)[number]): Row => ({ sourceId: source.id, externalKey: entry.externalKey, uriHash: entry.uriHash!, status: "failed", attempts: 0, lastAttemptAt: at, declared: null });
  // A try that gave nothing counts toward the limit only when the last row was a failure too; a new link starts again from one.
  const triesAfter = (entry: (typeof due)[number]) => (entry.status === "failed" ? (entry.attempts ?? 0) : 0) + 1;
  const rows: Row[] = [];

  const withIds = due.map(entry => ({ entry, id: agentIdOfKey(chain, entry.externalKey) }));
  for (const { entry } of withIds.filter(item => item.id === null)) rows.push({ ...base(entry), attempts: RESOLUTION_FAILED_MAX_ATTEMPTS, failReason: "the key is not an agent id" });
  const readable = withIds.filter((item): item is { entry: (typeof due)[number]; id: string } => item.id !== null);

  let uris: Array<string | null> | null;
  try {
    uris = readable.length > 0 ? await readUrisInChunks(deps, chain, source, readable.map(item => item.id)) : [];
  } catch (error) {
    const limiting = error instanceof Erc8004RpcBusyError || (error instanceof Erc8004RpcHttpError && (error.status === 403 || error.status === 429));
    chainPausedUntil.set(chain.chainKey, started + (limiting ? CHAIN_BACKOFF_MS : CHAIN_SHORT_BACKOFF_MS));
    tally.chainRead = limiting ? "throttled" : "failed";
    logFailure(`the ${chain.chainLabel} tokenURI read could not be made: ${error instanceof Error ? error.message : "unknown error"}; chain reads are paused for ${limiting ? 2 : 0.5} hours`);
    await save(db, rows);
    return tally;
  }
  if (uris === null) {
    chainPausedUntil.set(chain.chainKey, started + CHAIN_SHORT_BACKOFF_MS);
    tally.chainRead = "failed";
    logFailure(`the ${chain.chainLabel} tokenURI answer had an unexpected shape; chain reads are paused for 0.5 hours`);
    await save(db, rows);
    return tally;
  }
  tally.chainRead = "read";

  const texts = new Map<string, string>();
  const toFetch: Array<{ key: string; uri: string; kind: "web" | "ipfs" }> = [];
  const rowOf = new Map<string, Row>();
  readable.forEach(({ entry }, index) => {
    const uri = uris![index] ?? null;
    const link = entryUriFacts(uri);
    if (uri === null) rows.push({ ...base(entry), attempts: triesAfter(entry), failReason: "the chain gave no link" });
    else if (link.uriHash !== entry.uriHash) rows.push({ ...base(entry), attempts: RESOLUTION_FAILED_MAX_ATTEMPTS, failReason: "the link on the chain is not the one recorded" });
    else if (link.kind === "inline") {
      const text = inlineRegistrationText(uri);
      if (text === null) rows.push({ ...base(entry), status: "not_registration", readAt: at });
      else texts.set(entry.externalKey, text);
    } else if (link.kind === "web" || link.kind === "ipfs") toFetch.push({ key: entry.externalKey, uri: link.uri, kind: link.kind });
    else rows.push({ ...base(entry), status: "gone" });
  });

  const batch = pickClaimReads(toFetch, deps.maxPerRun, deps.maxPerHost);
  const readFile = deps.readFile ?? createRegistrationFileReader(batch.length);
  const byKey = new Map(due.map(entry => [entry.externalKey, entry]));
  for (const target of batch) {
    if (deps.now() >= started + deps.budgetMs) {
      tally.stoppedBy = "time";
      break;
    }
    const entry = byKey.get(target.key)!;
    const result = await readFile(target.uri, target.kind);
    if (result.status === "ok") texts.set(target.key, result.text);
    else if (result.status === "gone") rows.push({ ...base(entry), status: "gone" });
    else rows.push({ ...base(entry), attempts: triesAfter(entry), failReason: result.reason.slice(0, 200) });
  }

  // The claims of every file that was read, and the registry's wallet for those that name one.
  const named: Array<{ key: string; id: string }> = [];
  for (const [key, text] of Array.from(texts)) {
    const entry = byKey.get(key)!;
    const claims = parseRegistrationClaims(text, { chainId: chain.chainId, registry: chain.identityRegistry });
    if (claims.kind === "not_registration") {
      rows.push({ ...base(entry), status: "not_registration", readAt: at });
      continue;
    }
    const row: Row = {
      ...base(entry),
      status: "read",
      readAt: at,
      namesThisRegistry: claims.namesThisRegistry,
      claimedIds: claims.agentIds.filter(id => /^\d+$/.test(id)).join(" ").slice(0, 640),
      claimedWallets: claims.wallets.join(" "),
      chainWalletStatus: null,
      chainWallet: null,
      chainReadAt: null,
      declared: JSON.stringify(parseDeclared(text)),
    };
    rowOf.set(key, row);
    rows.push(row);
    if (claims.wallets.length > 0) named.push({ key, id: agentIdOfKey(chain, key)! });
  }
  if (named.length > 0) {
    let wallets: ChainWallet[];
    try {
      wallets = await (deps.readWallets ?? readWalletsFromChain)(chain, source, named.map(item => item.id));
    } catch (error) {
      logFailure(`the ${chain.chainLabel} getAgentWallet read could not be made: ${error instanceof Error ? error.message : "unknown error"}`);
      wallets = named.map(() => ({ status: "not_read" }));
    }
    named.forEach((item, index) => {
      const wallet = wallets[index] ?? { status: "not_read" };
      const row = rowOf.get(item.key)!;
      row.chainWalletStatus = wallet.status;
      row.chainWallet = wallet.status === "held" ? wallet.wallet.toLowerCase() : null;
      row.chainReadAt = wallet.status === "not_read" ? null : at;
      if (wallet.status !== "not_read") tally.walletsRead += 1;
    });
  }

  for (const row of rows) {
    if (row.status === "read") tally.read += 1;
    else if (row.status === "not_registration") tally.notRegistration += 1;
    else if (row.status === "gone") tally.gone += 1;
    else tally.failed += 1;
  }
  await save(db, rows);
  return tally;
}
