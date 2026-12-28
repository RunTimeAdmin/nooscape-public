import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { agentDirectoryEntries, ingestionSources, x402HostPayees, x402Hosts } from "../drizzle/schema";
import { API_CHAINS, servedChains } from "./apiChains";
import { directoryVisibilityCondition, getDb, requireDb } from "./db";
import { isMissingTable } from "./driverErrors";
import { createPoliteFetcher } from "./politeFetch";
import { NAMES_INTERVAL_MS, NAMES_TICK_LIMIT_MS } from "./robinhoodNames";
import { SAFE_FETCH_MAX_BODY_CEILING, type SafeFetchReason, type SafeFetchResult } from "./safeFetch";
import { stepIntervalGateMs } from "./stepInterval";
import { X402_FILE_PATH, X402_MAX_CANDIDATES, x402Candidates, x402Payees, type X402Payee } from "./x402Payees";

/**
 * The payee step of the worker (docs/approvals/2026-12-16-x402-seller-payees.md, stage 1): a dated record of where the x402 sellers among the
 * listed agents ask to be paid. Nothing public reads it yet. For each host a run takes, it does one of two things:
 *
 *  - Search. Read the host's x402 file and ask at most three of the resources it lists, with a plain GET and no payment, until one answers 402
 *    with payment terms that can be read. That resource is pinned.
 *  - Watch. Ask the pinned resource again, once a day, and keep the network and payee of each payment option. One resource and not several: a
 *    host may use other payees on other routes, and comparing two routes would show a change that never happened.
 *
 * The hosts are those of the agents listed on the chains the API serves, as in the daily export, and not those of the off-chain catalogues
 * (about 67,000 more). Every request goes through the polite fetcher: robots.txt first, a second between two requests to a host, no redirect
 * followed. Nothing else of an answer is kept, and nothing here is a verdict. The step never throws; with its tables missing it does nothing.
 */

export const X402_MAX_HOSTS_PER_RUN = 16;
/** A pinned resource is asked once in this long. */
export const X402_WATCH_AFTER_MS = 24 * 60 * 60 * 1000;
/** A host where nothing was found, or whose search kept failing, is searched again after this long. */
export const X402_SEARCH_AGAIN_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
export const X402_RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
export const X402_MAX_FAILED_SEARCHES = 5;
/** A pinned resource that gave no payment terms for this long is let go, and the host is searched again. */
export const X402_REPIN_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** The most payees kept for one resource on one network. */
export const X402_MAX_PAYEES = 20;
const X402_BUDGET_MS = 45_000;
/** A host can spend its robots.txt (which may move once), its file and its candidates. */
const REQUESTS_PER_HOST = 3 + X402_MAX_CANDIDATES;

export type X402PayeesDeps = {
  now: () => number;
  budgetMs: number;
  maxHosts: number;
  intervalMs: number;
  features?: string;
  /** Asks one address with a GET. Tests replace it; by default it is the polite fetcher of the run. */
  fetch?: (url: string) => Promise<SafeFetchResult>;
};

type Tally = { hosts: number; watched: number; watchFailed: number; found: number; noneFound: number; searchFailed: number; newPayees: number; stoppedBy: "time" | null };

export type X402PayeesResult = { state: "busy" | "idle" | "unavailable" | "too_late" | "nothing_due" } | ({ state: "completed"; ms: number } & Tally);

let running = false;
let lastStartedAt = 0;

/** Forgets when the step last ran, as a start of the app does (tests). */
export function resetX402PayeesClock() {
  lastStartedAt = 0;
}

const logFailure = (message: string) => console.error(JSON.stringify({ event: "nooscape_x402_payees_failed", message: message.slice(0, 400) }));

type Db = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type HostRow = typeof x402Hosts.$inferSelect;
type DueHost = { host: string; row: HostRow | null };

/** The hosts due a look: the pinned ones first, so a day's watch is not held up by a search, then the never asked, then the rest. */
async function dueHosts(db: Db, started: number, limit: number, features?: string): Promise<DueHost[]> {
  const protocols = servedChains(features).flatMap(chain => [...API_CHAINS[chain].protocols]);
  if (protocols.length === 0) return [];
  const before = (ms: number) => new Date(started - ms);
  const listed = db
    .selectDistinct({ host: agentDirectoryEntries.locatorHost })
    .from(agentDirectoryEntries)
    .innerJoin(ingestionSources, eq(agentDirectoryEntries.sourceId, ingestionSources.id))
    .where(and(isNotNull(agentDirectoryEntries.locatorHost), inArray(agentDirectoryEntries.protocol, protocols as (typeof agentDirectoryEntries.protocol._.data)[]), directoryVisibilityCondition()))
    .as("listed");
  const rows = await db
    .select({ host: listed.host, row: x402Hosts })
    .from(listed)
    .leftJoin(x402Hosts, eq(x402Hosts.host, listed.host))
    .where(
      or(
        isNull(x402Hosts.host),
        and(eq(x402Hosts.status, "found"), lte(x402Hosts.lastAttemptAt, before(X402_WATCH_AFTER_MS))),
        and(eq(x402Hosts.status, "failed"), lt(x402Hosts.attempts, X402_MAX_FAILED_SEARCHES), lte(x402Hosts.lastAttemptAt, before(X402_RETRY_AFTER_MS))),
        lte(x402Hosts.lastAttemptAt, before(X402_SEARCH_AGAIN_AFTER_MS))
      )
    )
    .orderBy(sql`CASE WHEN ${x402Hosts.status} = 'found' THEN 0 WHEN ${x402Hosts.host} IS NULL THEN 1 ELSE 2 END`, asc(x402Hosts.lastAttemptAt), asc(listed.host))
    .limit(limit);
  return rows.map(({ host, row }) => ({ host: host!, row }));
}

/** Reasons that can pass: the host is asked again in hours. Any other (a robots.txt that says no, a redirect, a name that is refused) settles the search. */
const PASSING: ReadonlySet<SafeFetchReason> = new Set<SafeFetchReason>(["unresolvable", "timeout", "connection_failed", "tls_failed", "response_invalid", "robots_unavailable"]);
const mayPass = (answer: SafeFetchResult) => (answer.ok ? answer.status === 429 || answer.status >= 500 : PASSING.has(answer.reason));

class OutOfTime extends Error {}

type Found = { resource: string; payees: X402Payee[] };

async function search(host: string, ask: (url: string) => Promise<SafeFetchResult>): Promise<Found | "none_found" | "failed"> {
  const file = await ask(`https://${host}${X402_FILE_PATH}`);
  if (!file.ok || file.status !== 200 || file.truncated) return mayPass(file) ? "failed" : "none_found";
  let passing = false;
  for (const resource of x402Candidates(file.body.toString("utf8"), host)) {
    const answer = await ask(resource);
    const payees = answer.ok ? x402Payees(answer) : [];
    if (payees.length > 0) return { resource, payees };
    passing ||= mayPass(answer);
  }
  return passing ? "failed" : "none_found";
}

/** Keeps the payees of one good read: a new row for one not seen before on this resource and network, a later last date for one that was. */
async function savePayees(db: Db, host: string, read: Found, at: Date): Promise<{ added: number; full: boolean }> {
  const resourceHash = createHash("sha256").update(read.resource, "utf8").digest("hex");
  const known = await db
    .select({ network: x402HostPayees.network, payTo: x402HostPayees.payTo })
    .from(x402HostPayees)
    .where(and(eq(x402HostPayees.host, host), eq(x402HostPayees.resourceHash, resourceHash)));
  const keys = new Set(known.map(row => `${row.network} ${row.payTo}`));
  const perNetwork = new Map<string, number>();
  for (const row of known) perNetwork.set(row.network, (perNetwork.get(row.network) ?? 0) + 1);
  let added = 0;
  let full = false;
  for (const { network, payTo } of read.payees) {
    if (!keys.has(`${network} ${payTo}`)) {
      const count = perNetwork.get(network) ?? 0;
      if (count >= X402_MAX_PAYEES) {
        full = true;
        continue;
      }
      perNetwork.set(network, count + 1);
      added += 1;
    }
    await db.insert(x402HostPayees).values({ host, resourceHash, network, payTo, firstSeenAt: at, lastSeenAt: at }).onDuplicateKeyUpdate({ set: { lastSeenAt: at } });
  }
  return { added, full };
}

async function saveHost(db: Db, row: typeof x402Hosts.$inferInsert) {
  const { host: _host, ...rest } = row;
  await db.insert(x402Hosts).values(row).onDuplicateKeyUpdate({ set: rest });
}

async function readHost(db: Db, { host, row }: DueHost, ask: (url: string) => Promise<SafeFetchResult>, at: Date, tally: Tally) {
  const pinned = row?.status === "found" && row.resource !== null ? row : null;
  const keep = async (read: Found) => {
    const { added, full } = await savePayees(db, host, read, at);
    const changesOften = full || (pinned?.resource === read.resource && pinned.changesOften);
    await saveHost(db, { host, status: "found", resource: read.resource, changesOften, attempts: 0, lastAttemptAt: at, lastReadAt: at });
    tally.newPayees += added;
  };
  if (pinned && pinned.lastReadAt !== null && at.getTime() - pinned.lastReadAt.getTime() < X402_REPIN_AFTER_MS) {
    const answer = await ask(pinned.resource!);
    const payees = answer.ok ? x402Payees(answer) : [];
    if (payees.length > 0) {
      await keep({ resource: pinned.resource!, payees });
      tally.watched += 1;
    } else {
      await saveHost(db, { ...pinned, attempts: pinned.attempts + 1, lastAttemptAt: at });
      tally.watchFailed += 1;
    }
    return;
  }
  const result = await search(host, ask);
  if (typeof result === "object") {
    await keep(result);
    tally.found += 1;
    return;
  }
  const attempts = result === "failed" ? (row?.status === "failed" ? row.attempts : 0) + 1 : 0;
  await saveHost(db, { host, status: result, resource: null, changesOften: false, attempts, lastAttemptAt: at, lastReadAt: row?.lastReadAt ?? null });
  if (result === "failed") tally.searchFailed += 1;
  else tally.noneFound += 1;
}

/** Runs the payee step once. Never throws. */
export async function runX402Payees(overrides: Partial<X402PayeesDeps> & { tickStartedAt?: number } = {}): Promise<X402PayeesResult> {
  if (running) return { state: "busy" };
  const deps: X402PayeesDeps = { now: () => Date.now(), budgetMs: X402_BUDGET_MS, maxHosts: X402_MAX_HOSTS_PER_RUN, intervalMs: NAMES_INTERVAL_MS, ...overrides };
  const started = deps.now();
  if (overrides.tickStartedAt !== undefined && started - overrides.tickStartedAt > NAMES_TICK_LIMIT_MS) return { state: "too_late" };
  if (deps.intervalMs > 0 && lastStartedAt !== 0 && started - lastStartedAt < stepIntervalGateMs(deps.intervalMs)) return { state: "idle" };
  running = true;
  try {
    const database = await getDb();
    if (!database) return { state: "unavailable" };
    const db = requireDb(database);
    const due = await dueHosts(db, started, deps.maxHosts, deps.features);
    if (due.length === 0) return { state: "nothing_due" };
    lastStartedAt = started;
    const tally: Tally = { hosts: 0, watched: 0, watchFailed: 0, found: 0, noneFound: 0, searchFailed: 0, newPayees: 0, stoppedBy: null };
    const polite = createPoliteFetcher({ concurrency: 1, budget: due.length * REQUESTS_PER_HOST });
    const get = deps.fetch ?? ((url: string) => polite.fetch(url, { accept: "application/json", maxBodyBytes: SAFE_FETCH_MAX_BODY_CEILING, maxRedirects: 0 }));
    const ask = (url: string) => {
      // A host cut short by the clock is written nowhere, so the next run takes it from the start.
      if (deps.now() >= started + deps.budgetMs) throw new OutOfTime();
      return get(url);
    };
    for (const host of due) {
      try {
        await readHost(db, host, ask, new Date(deps.now()), tally);
        tally.hosts += 1;
      } catch (error) {
        if (!(error instanceof OutOfTime)) throw error;
        tally.stoppedBy = "time";
        break;
      }
    }
    console.log(JSON.stringify({ event: "nooscape_x402_payees", ...tally }));
    return { state: "completed", ...tally, ms: deps.now() - started };
  } catch (error) {
    if (isMissingTable(error)) return { state: "unavailable" };
    logFailure(error instanceof Error ? error.message : "unknown error");
    return { state: "unavailable" };
  } finally {
    running = false;
  }
}
