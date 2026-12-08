import { and, asc, eq, gt, gte, inArray, sql } from "drizzle-orm";
import { agentClaimEdits, agentDirectoryChainActivity, agentDirectoryEntries, agentDirectoryRegistryRows, agentReputationEvents, agentSolanaActivity, ingestionSources } from "../drizzle/schema";
import { getDb, isHandoutEvent, listVisibleDirectoryKeys, requireDb, type DirectoryMintAnchor } from "./db";
import { readPage } from "./webhookPaging";
import { evmIdentityChain } from "./ingestion/evmIdentityChains";

/**
 * Where the webhook pass reads what happened (docs/data-access-2026-10-19.md, stage D5): the claim history, the ownership ledgers, the
 * Robinhood rating ledger and the entries themselves. Every read is for the listings somebody watches, in chunks, so a pass costs what
 * the watches cost and not what the ledgers hold. A chunk is read one page at a time, oldest first, and a page that fills says how far it
 * got, so a backlog is worked off over several passes. Nothing here writes.
 */

export type WatchedEntry = { id: string; protocol: string; sourceId: string; externalKey: string; visible: boolean };

export type ClaimEditFact = { seq: number; entryId: string; kind: string; field: string | null; wallet: string | null; reason: string | null; occurredAt: Date };
export type TransferFact = { ref: string; entryId: string; from: string | null; to: string | null; blockNumber: number | null; transactionRef: string; isHandout: boolean; createdAt: Date };
/** A rating added or taken back. It says that, and when Nooscape recorded it: the public API gives counts and not the rating, who made it or where it is. */
export type RatingFact = { ref: string; entryId: string; kind: "added" | "revoked"; createdAt: Date };

/**
 * What a read found, and whether it stopped at the limit (so there may be more). A read that fills a page also says how far it got, as
 * `through`: for every listing asked about, nothing is left unread up to it. It is a claim sequence number, or for the ledgers a time in
 * milliseconds. The pass moves its cursor there and the next read goes on from it, so a page that is full is a step forward and never the
 * same page again (outside review of 2 November 2026, M2). A full read with no `through` is read as before: the cursor stays.
 */
export type Found<T> = { rows: T[]; full: boolean; through?: number };

export type EventSource = {
  entries: (ids: string[]) => Promise<WatchedEntry[]>;
  maxClaimSeq: () => Promise<number>;
  /** Claim history rows after a sequence number and not older than a date. The date keeps a re-read from reaching rows whose deliveries have been tidied away. */
  claimEdits: (afterSeq: number, entryIds: string[], since: Date) => Promise<Found<ClaimEditFact>>;
  /** Ownership changes recorded since a time, for entries on the EVM ledger or the Solana one. */
  transfers: (since: Date, entries: WatchedEntry[]) => Promise<Found<TransferFact>>;
  /** Ratings added or revoked since a time, for Robinhood entries. */
  ratings: (since: Date, entries: WatchedEntry[]) => Promise<Found<RatingFact>>;
};

/**
 * Robinhood ratings up to this block are history, never events. The ratings walk stood still from 11 October 2026 and the chain's head was
 * here on 25 November, when it was found; the rows it catches up on are recorded now, so without this a rating weeks old would be sent as new.
 */
export const RATING_EVENTS_AFTER_BLOCK = 123_098_382;

/** Most rows one read returns for one chunk of listings: a page. */
export const READ_LIMIT = 5_000;
const CHUNK = 200;

/** The lower of two positions, where there may be none yet: every chunk has been read at least this far. */
const lowest = (so_far: number | undefined, position: number) => (so_far === undefined ? position : Math.min(so_far, position));
/** What a read says of itself once its chunks are read: full, and through where, or not full. */
const stopped = (through: number | undefined): { full: boolean; through?: number } => (through === undefined ? { full: false } : { full: true, through });

const chunks = <T>(items: T[], size = CHUNK): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

const isEvm = (entry: WatchedEntry) => entry.externalKey.startsWith("eip155:");
const tokenIdOf = (entry: WatchedEntry) => Number(entry.externalKey.split(":")[3]);

/** The ledgers behind the pass. `limit` is the page; the tests use a small one. */
export function createDbEventSource(limit: number = READ_LIMIT): EventSource {
  return {
    entries: async ids => {
      if (ids.length === 0) return [];
      const db = requireDb(await getDb());
      const found: Array<{ id: string; protocol: string; sourceId: string; externalKey: string }> = [];
      for (const part of chunks(ids)) {
        found.push(...(await db.select({ id: agentDirectoryEntries.id, protocol: agentDirectoryEntries.protocol, sourceId: agentDirectoryEntries.sourceId, externalKey: agentDirectoryEntries.externalKey }).from(agentDirectoryEntries).where(inArray(agentDirectoryEntries.id, part))));
      }
      const visible = new Set<string>();
      for (const part of chunks(found.map(entry => entry.id))) (await listVisibleDirectoryKeys(part)).forEach((_key, id) => visible.add(id));
      // A registration the listing rules hold out has no entry, but its registry row keeps the entry's id (publishAgentRegistryListing). So a
      // watch on it still names the agent, and is told that it left and, when it is listed again under the same id, that it is back.
      const known = new Set(found.map(entry => entry.id));
      const heldOut: WatchedEntry[] = [];
      for (const part of chunks(ids.filter(id => !known.has(id)))) {
        const rows = await db
          .select({ id: agentDirectoryRegistryRows.id, protocol: agentDirectoryRegistryRows.protocol, sourceId: agentDirectoryRegistryRows.sourceId, externalKey: agentDirectoryRegistryRows.externalKey })
          .from(agentDirectoryRegistryRows)
          .where(inArray(agentDirectoryRegistryRows.id, part));
        heldOut.push(...rows.map(row => ({ ...row, visible: false })));
      }
      return [...found.map(entry => ({ ...entry, visible: visible.has(entry.id) })), ...heldOut];
    },

    maxClaimSeq: async () => {
      const db = requireDb(await getDb());
      const [row] = await db.select({ top: sql<number | null>`max(${agentClaimEdits.seq})` }).from(agentClaimEdits);
      return Number(row?.top ?? 0);
    },

    claimEdits: async (afterSeq, entryIds, since) => {
      const db = requireDb(await getDb());
      const out: ClaimEditFact[] = [];
      let through: number | undefined;
      for (const part of chunks(entryIds)) {
        const rows = await db
          .select({ seq: agentClaimEdits.seq, entryId: agentClaimEdits.entryId, kind: agentClaimEdits.kind, field: agentClaimEdits.field, wallet: agentClaimEdits.wallet, reason: agentClaimEdits.reason, occurredAt: agentClaimEdits.occurredAt })
          .from(agentClaimEdits)
          .where(and(gt(agentClaimEdits.seq, afterSeq), gte(agentClaimEdits.occurredAt, since), inArray(agentClaimEdits.entryId, part)))
          .orderBy(asc(agentClaimEdits.seq))
          .limit(limit);
        if (rows.length >= limit) through = lowest(through, Number(rows[rows.length - 1]!.seq));
        out.push(...rows.map(row => ({ ...row, seq: Number(row.seq) })));
      }
      return { rows: out, ...stopped(through) };
    },

    transfers: async (since, entries) => {
      const db = requireDb(await getDb());
      const out: TransferFact[] = [];
      let through: number | undefined;
      const evm = entries.filter(isEvm);
      const solana = entries.filter(entry => !isEvm(entry));
      for (const part of chunks(evm)) {
        const byKey = new Map(part.map(entry => [`${entry.sourceId}\n${entry.externalKey}`, entry]));
        const keys = part.map(entry => entry.externalKey);
        const page = await readPage(size => db
          .select({
            id: agentDirectoryChainActivity.id,
            sourceId: agentDirectoryChainActivity.sourceId,
            externalKey: agentDirectoryChainActivity.externalKey,
            kind: agentDirectoryChainActivity.kind,
            blockNumber: agentDirectoryChainActivity.blockNumber,
            transactionHash: agentDirectoryChainActivity.transactionHash,
            fromAddress: agentDirectoryChainActivity.fromAddress,
            toAddress: agentDirectoryChainActivity.toAddress,
            createdAt: agentDirectoryChainActivity.createdAt,
          })
          .from(agentDirectoryChainActivity)
          .where(and(inArray(agentDirectoryChainActivity.externalKey, keys), inArray(agentDirectoryChainActivity.kind, ["mint", "secondary"]), gte(agentDirectoryChainActivity.createdAt, since)))
          .orderBy(asc(agentDirectoryChainActivity.createdAt), asc(agentDirectoryChainActivity.id))
          .limit(size), limit, row => row.createdAt.getTime());
        const rows = page.rows;
        if (page.through !== undefined) through = lowest(through, page.through);
        // The mint of each listing, which the hand-out rule measures from. It may be older than the window, so it is read on its own.
        const anchors = new Map<string, DirectoryMintAnchor>();
        const mints = await db
          .select({ sourceId: agentDirectoryChainActivity.sourceId, externalKey: agentDirectoryChainActivity.externalKey, block: sql<number | null>`min(${agentDirectoryChainActivity.blockNumber})`, to: sql<string | null>`min(${agentDirectoryChainActivity.toAddress})` })
          .from(agentDirectoryChainActivity)
          .where(and(inArray(agentDirectoryChainActivity.externalKey, keys), eq(agentDirectoryChainActivity.kind, "mint")))
          .groupBy(agentDirectoryChainActivity.sourceId, agentDirectoryChainActivity.externalKey);
        for (const mint of mints) anchors.set(`${mint.sourceId}\n${mint.externalKey}`, { sourceId: mint.sourceId, externalKey: mint.externalKey, anchorMintBlock: mint.block === null ? null : Number(mint.block), anchorMintTo: mint.to });
        for (const row of rows) {
          const entry = byKey.get(`${row.sourceId}\n${row.externalKey}`);
          if (!entry || row.kind !== "secondary") continue;
          out.push({
            ref: `own:${row.id}`,
            entryId: entry.id,
            from: row.fromAddress,
            to: row.toAddress,
            blockNumber: Number(row.blockNumber),
            transactionRef: row.transactionHash,
            // The mint hour is the chain's own number of blocks, from the table every block-measured rule reads.
            isHandout: isHandoutEvent("secondary", Number(row.blockNumber), row.fromAddress, anchors.get(`${row.sourceId}\n${row.externalKey}`), evmIdentityChain(entry.protocol) ?? undefined),
            createdAt: row.createdAt,
          });
        }
      }
      for (const part of chunks(solana)) {
        const byKey = new Map(part.map(entry => [`${entry.sourceId}\n${entry.externalKey}`, entry]));
        const page = await readPage(size => db
          .select({
            id: agentSolanaActivity.id,
            sourceId: agentSolanaActivity.sourceId,
            externalKey: agentSolanaActivity.externalKey,
            transactionSignature: agentSolanaActivity.transactionSignature,
            fromOwner: agentSolanaActivity.fromOwner,
            toOwner: agentSolanaActivity.toOwner,
            createdAt: agentSolanaActivity.createdAt,
          })
          .from(agentSolanaActivity)
          .where(and(inArray(agentSolanaActivity.externalKey, part.map(entry => entry.externalKey)), eq(agentSolanaActivity.kind, "transfer"), gte(agentSolanaActivity.createdAt, since)))
          .orderBy(asc(agentSolanaActivity.createdAt), asc(agentSolanaActivity.id))
          .limit(size), limit, row => row.createdAt.getTime());
        const rows = page.rows;
        if (page.through !== undefined) through = lowest(through, page.through);
        for (const row of rows) {
          const entry = byKey.get(`${row.sourceId}\n${row.externalKey}`);
          if (entry) out.push({ ref: `own:${row.id}`, entryId: entry.id, from: row.fromOwner, to: row.toOwner, blockNumber: null, transactionRef: row.transactionSignature, isHandout: false, createdAt: row.createdAt });
        }
      }
      return { rows: out, ...stopped(through) };
    },

    ratings: async (since, entries) => {
      const db = requireDb(await getDb());
      const out: RatingFact[] = [];
      let through: number | undefined;
      // Only the Robinhood registry's ratings are shown by the public API (as counts), so only they are told about. BNB ratings are internal evidence.
      const wanted = entries.filter(entry => entry.protocol === "erc8004" && isEvm(entry) && Number.isSafeInteger(tokenIdOf(entry)));
      if (wanted.length === 0) return { rows: out, full: false };
      // The Robinhood registry's ratings are the rows of its reputation source, which is not the identity source its entries carry (the
      // directory's own count of them is read the same way). Without an active reputation source nothing is read, as the count says nothing.
      const [reputation] = await db
        .select({ id: ingestionSources.id })
        .from(ingestionSources)
        .where(and(eq(ingestionSources.protocol, "erc8004_reputation"), eq(ingestionSources.state, "active")))
        .limit(1);
      if (!reputation) return { rows: out, full: false };
      for (const part of chunks(wanted)) {
        // The ledger rows carry the reputation registry's source and the entries the identity registry's, so a row finds its listing by token id alone.
        const byKey = new Map(part.map(entry => [tokenIdOf(entry), entry]));
        const page = await readPage(size => db
          .select({
            id: agentReputationEvents.id,
            sourceId: agentReputationEvents.sourceId,
            agentId: agentReputationEvents.agentId,
            kind: agentReputationEvents.kind,
            createdAt: agentReputationEvents.createdAt,
          })
          .from(agentReputationEvents)
          .where(and(eq(agentReputationEvents.sourceId, reputation.id), inArray(agentReputationEvents.agentId, part.map(tokenIdOf)), inArray(agentReputationEvents.kind, ["new_feedback", "feedback_revoked"]), gt(agentReputationEvents.blockNumber, RATING_EVENTS_AFTER_BLOCK), gte(agentReputationEvents.createdAt, since)))
          .orderBy(asc(agentReputationEvents.createdAt), asc(agentReputationEvents.id))
          .limit(size), limit, row => row.createdAt.getTime());
        const rows = page.rows;
        if (page.through !== undefined) through = lowest(through, page.through);
        for (const row of rows) {
          const entry = byKey.get(Number(row.agentId));
          if (entry) out.push({ ref: `fb:${row.id}`, entryId: entry.id, kind: row.kind === "new_feedback" ? "added" : "revoked", createdAt: row.createdAt });
        }
      }
      return { rows: out, ...stopped(through) };
    },
  };
}

export const dbEventSource = createDbEventSource();
