import { z } from "zod";
import type { WalletRead } from "./agentWallet";
import { AGENT_ID_MAX_CHARS, API_CHAINS, CHAIN_KEYS, type ApiChain } from "./apiChains";
import { CHAIN_BLOCKS_PER_DAY } from "./db";
import { canonicalHost } from "./hostName";
import { erc8004ChainOfProtocol } from "./ingestion/erc8004Chains";
import { registrationFileFlag, type RegistrationFileFlag } from "./registrationClaims";

/**
 * The pre-flight check (docs/data-access-2026-10-19.md, stage D3): for an agent, a wallet or an endpoint URL, the evidence level, a few
 * flags and the sources they were read from. Facts only. A flag is a dated count or date from Nooscape's own records with the basis it
 * rests on, and `present` says only that Nooscape has recorded one. Nothing here says that an agent is safe or unsafe, and no flag is
 * weighed into a score. This file holds the parts that need nothing from the API's router: the request, the thresholds and the flags.
 */

export const CHECK_STATEMENT =
  "These are dated facts about a listing, each with the date or block it was read at. None of them is a verdict: Nooscape does not say that an agent is safe or unsafe, and a flag that is present is a fact to weigh and not a finding.";

/** A listing first seen by Nooscape within this many days has `first_seen.present` true. */
export const FIRST_SEEN_WITHIN_DAYS = 30;
/** The most listings a check of a wallet or an endpoint URL answers for, newest first. */
export const CHECK_RESULT_LIMIT = 10;
/** The registry events the entry read keeps for one agent (server/db.ts). When it holds this many, it may not hold the latest. */
export const REGISTRY_EVENT_LIST_LIMIT = 24;

const REGISTRY_OPTIONS = ["solana_8004", "solana_said", "solana_registry", "solana_agenc"] as const;

const walletText = z
  .string()
  .trim()
  .regex(/^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/, "wallet must be a wallet address");

const payToText = z.string().trim().regex(/^0x[0-9a-fA-F]{40}$/, "pay_to must be an address");

/**
 * Exactly one subject: an agent by chain and id, the wallet that registered agents, or the host of an endpoint URL. `chains` are the
 * chains the API serves now, which the router reads from the switches on each request (server/apiChains.ts). An agent may carry `pay_to`,
 * an address that is compared with the wallet the agent's registry holds (docs/check-pay-to-2026-11-20.md).
 */
export const checkRequestSchemaFor = (chains: readonly ApiChain[]) =>
  z
    .object({
      agent: z.object({ chain: z.string().max(16), id: z.string().max(AGENT_ID_MAX_CHARS), registry: z.enum(REGISTRY_OPTIONS).optional() }).strict().optional(),
      wallet: walletText.optional(),
      url: z.string().trim().min(8).max(2048).optional(),
      chain: z.enum(chains as [ApiChain, ...ApiChain[]]).optional(),
      pay_to: payToText.optional(),
    })
    .strict()
    .refine(value => [value.agent, value.wallet, value.url].filter(item => item !== undefined).length === 1, { message: "give exactly one of agent, wallet or url" })
    .refine(value => value.chain === undefined || value.agent === undefined, { message: "chain narrows a wallet or a url, and an agent already names its chain" })
    .refine(value => value.pay_to === undefined || value.agent !== undefined, { message: "pay_to goes with an agent: it is compared with that agent's wallet" })
    .refine(value => value.pay_to === undefined || value.agent === undefined || API_CHAINS[value.agent.chain as ApiChain]?.chainId !== null, {
      message: "pay_to is compared with an EVM registry's agent wallet, and this chain has none",
    });

/** The request as it reads with every extra chain off: the three chains the API has always served. */
const checkRequestSchema = checkRequestSchemaFor(CHAIN_KEYS);

export type CheckRequest = z.infer<typeof checkRequestSchema>;

/** The lower-case host of an http or https address, or null for anything else. Nothing is fetched: the host is only matched against the hosts agents registered. */
export function hostOfUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  // Every trailing dot goes, as it does where a host is stored (hostName.ts): a host registered as "a.example." is "a.example".
  return canonicalHost(url.hostname);
}

// ---------------------------------------------------------------- pay_to

/** What is said beside every comparison of an address with an agent's wallet: what was read, and what a match does not show. */
export const PAY_TO_BASIS =
  "The address you gave, compared with the wallet that the agent's registry returned for getAgentWallet when the check ran. A registry holds a wallet only when the agent's owner registered one or set one with that wallet's signature, and it clears the wallet when the agent changes hands, so none is common. A match shows only that the registry lists that address as the agent's wallet. It does not show that the endpoint, the network of the payment or the payee a payment names is the agent's, and a delegation from the wallet is not read.";

/**
 * Addresses that tokens are sent to in order to destroy them: the zero address and the conventional 0x...dEaD. No one is known to hold a key
 * for either, so a payment made to one reaches no one. A fact about the address alone, given whatever the registry holds.
 */
export const BURN_ADDRESSES: ReadonlySet<string> = new Set(["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]);

export type PayToOutcome = "matches_agent_wallet" | "differs_from_agent_wallet" | "no_agent_wallet" | "not_read";

export type PayToResult = {
  address: string;
  burn_address: boolean;
  outcome: PayToOutcome;
  agent_wallet: string | null;
  read_at: string | null;
  reason: string | null;
  basis: string;
};

/** A pay_to set against what the agent's registry holds. A read that was not made has no date and no wallet, and says why. */
export function payToResult(payTo: string, read: WalletRead, now: Date): PayToResult {
  const address = payTo.toLowerCase();
  const burn_address = BURN_ADDRESSES.has(address);
  if (read.status === "not_read") return { address, burn_address, outcome: "not_read", agent_wallet: null, read_at: null, reason: read.reason, basis: PAY_TO_BASIS };
  const wallet = read.status === "held" ? read.wallet.toLowerCase() : null;
  const outcome: PayToOutcome = wallet === null ? "no_agent_wallet" : wallet === address ? "matches_agent_wallet" : "differs_from_agent_wallet";
  // A kept answer says when it was read, not when it was given.
  return { address, burn_address, outcome, agent_wallet: wallet, read_at: new Date(read.readAt ?? now.getTime()).toISOString(), reason: null, basis: PAY_TO_BASIS };
}

// ---------------------------------------------------------------- the flags

type Iso = string | null;
const iso = (value: Date | string | null | undefined): Iso => (value ? new Date(value).toISOString() : null);

export type CheckFlagsInput = {
  chain: ApiChain;
  now: Date;
  entry: {
    firstSeenAt: Date | string | null;
    related?: { sameWallet: number; sameName: number; sameHost: number } | null;
    activity?: {
      secondaryTransferCount: number | null;
      handoutCount: number | null;
      events: Array<{ kind: string; blockNumber: number; isHandout?: boolean }>;
    } | null;
    ratings?: { measuredThroughBlock: number | null; ratingCount: number; revokedCount: number; truncated?: boolean } | null;
    /** On the six chains the claims step reads: the flag from its row, or null when the row could not be read. Absent on any other chain. */
    registrationFile?: RegistrationFileFlag | null;
  };
  facts: { activityThroughBlock: number | null; solana: { transfers: number; latestRecordedAt: Date | string | null } | null };
};

/**
 * What the fleet flag's counts rest on. On a registry chain the wallet and host counts run over every registration Nooscape holds for
 * that registry, listed or not (registryRelatedCounts in server/db.ts, worded the same way on the agent page); the name count, and every
 * count on another chain, run over the listings Nooscape shows. The host and name counts include what other wallets registered, and
 * anyone can register an agent that names a host or a name, so they show no common ownership.
 */
function fleetBasis(chain: ApiChain): string {
  const registryChain = API_CHAINS[chain].protocols.some(protocol => erc8004ChainOfProtocol(protocol) !== null);
  const wallet = registryChain
    ? "The count includes this agent, and runs over every registration Nooscape holds for this registry, listed or not."
    : "The count includes this agent, and counts the listings Nooscape shows.";
  const others = registryChain
    ? "same_host_others counts the other registrations that share this agent's host, listed or not, and same_name_others the other listings that share its name, whoever registered them."
    : "same_host_others and same_name_others count the other listings that share this agent's host or name, whoever registered them.";
  return `A fleet means identities registered by one wallet, and nothing more. ${wallet} ${others} They do not show common ownership: anyone can register an agent that names a host or a name.`;
}

/**
 * The four flags the plan names (new, ownership changed, revoked feedback share, fleet size), and the registration file's claims beside the
 * registry (docs/approvals/2026-12-09-registration-claims.md, stage 3).
 */
export function checkFlags({ chain, now, entry, facts }: CheckFlagsInput) {
  // ---- new: when Nooscape first saw the listing
  const first = entry.firstSeenAt ? new Date(entry.firstSeenAt) : null;
  const ageMs = first ? now.getTime() - first.getTime() : null;
  const firstSeen = {
    present: ageMs === null ? null : ageMs < FIRST_SEEN_WITHIN_DAYS * 24 * 60 * 60 * 1000,
    first_seen_at: iso(first),
    days_since_first_seen: ageMs === null ? null : Math.max(Math.floor(ageMs / (24 * 60 * 60 * 1000)), 0),
    threshold_days: FIRST_SEEN_WITHIN_DAYS,
    basis: "When Nooscape first saw this listing. It is not when the agent was registered: a listing found while Nooscape read a registry's history is dated by that read.",
  };

  // ---- ownership changed: transfers Nooscape has recorded
  const activity = entry.activity ?? null;
  let ownership: Record<string, unknown>;
  if (activity && activity.secondaryTransferCount !== null && activity.handoutCount !== null) {
    const changes = Math.max(activity.secondaryTransferCount - activity.handoutCount, 0);
    // The entry read keeps the oldest events and no more than this many, so with that many in hand the latest may not be among them.
    const complete = activity.events.length < REGISTRY_EVENT_LIST_LIMIT;
    const transferBlocks = activity.events.filter(event => event.kind === "secondary" && !event.isHandout).map(event => event.blockNumber);
    const latest = complete && transferBlocks.length > 0 ? Math.max(...transferBlocks) : null;
    const head = facts.activityThroughBlock;
    const blocksSince = latest !== null && head !== null ? Math.max(head - latest, 0) : null;
    ownership = {
      present: changes > 0,
      changes_recorded: changes,
      handouts_recorded: activity.handoutCount,
      latest_change_block: latest,
      ledger_through_block: head,
      blocks_since_latest_change: blocksSince,
      // Only Robinhood Chain has a block rate the site states (about 0.1 s). The ledger holds blocks, not clocks, so this is a proxy and not a date.
      block_days_since_latest_change: chain === "robinhood" && blocksSince !== null ? Math.round((blocksSince / CHAIN_BLOCKS_PER_DAY) * 10) / 10 : null,
      latest_change_recorded_at: null,
      basis:
        "Changes of hands recorded in Nooscape's ledger of the registry's transfers, apart from the platform hand-outs made just after a mint. The ledger holds block numbers and not times." +
        (chain === "robinhood" ? " A block day is 864,000 blocks, a proxy." : "") +
        (latest === null && changes > 0 && !complete ? " This agent has more events than the list read for it holds, so the latest block is not given." : ""),
    };
  } else if (facts.solana) {
    ownership = {
      present: facts.solana.transfers > 0,
      changes_recorded: facts.solana.transfers,
      handouts_recorded: null,
      latest_change_block: null,
      ledger_through_block: null,
      blocks_since_latest_change: null,
      block_days_since_latest_change: null,
      latest_change_recorded_at: iso(facts.solana.latestRecordedAt),
      basis:
        "Transfers recorded when two reads of the registry showed a new owner. The date is when Nooscape recorded it, so a transfer is no later than that and may be earlier. One before Nooscape's first read of the agent is not recorded.",
    };
  } else {
    ownership = {
      present: null,
      changes_recorded: null,
      handouts_recorded: null,
      latest_change_block: null,
      ledger_through_block: null,
      blocks_since_latest_change: null,
      block_days_since_latest_change: null,
      latest_change_recorded_at: null,
      basis: "Ownership changes are not measured for this registry, or the ledger has not covered this agent yet. That is not the same as none.",
    };
  }

  // ---- revoked feedback share: ratings read on Robinhood Chain
  const ratings = entry.ratings ?? null;
  // The entry read keeps the oldest events and no more than a set number. For an agent that has more, the counts are a floor: a share would be a guess and a count of none would not mean none.
  const cut = ratings?.truncated === true;
  const revoked = ratings
    ? {
        present: ratings.revokedCount > 0 ? true : cut ? null : false,
        rating_count: ratings.ratingCount,
        revoked_count: ratings.revokedCount,
        revoked_share: !cut && ratings.ratingCount > 0 ? Math.round((ratings.revokedCount / ratings.ratingCount) * 1000) / 1000 : null,
        measured_through_block: ratings.measuredThroughBlock,
        basis: "Ratings recorded against the agent in the registry's reputation ledger, and how many of them were later revoked by the rater. It says nothing about whether a rating was fair." +
          (cut ? " This agent has more events than the list read for it holds, so the counts cover the oldest events only and no share is given." : ""),
      }
    : {
        present: null,
        rating_count: null,
        revoked_count: null,
        revoked_share: null,
        measured_through_block: null,
        basis: chain === "robinhood"
          ? "The ratings of this registry are not read up to date, so nothing is measured for this agent. That is not the same as none."
          : "Ratings are read on Robinhood Chain only, so nothing is measured for this agent.",
      };

  // ---- fleet size: listings registered by one wallet
  const related = entry.related ?? null;
  const fleet = related
    ? {
        present: related.sameWallet > 0,
        listed_by_same_wallet: related.sameWallet + 1,
        same_host_others: related.sameHost,
        same_name_others: related.sameName,
        basis: fleetBasis(chain),
      }
    : { present: null, listed_by_same_wallet: null, same_host_others: null, same_name_others: null, basis: "The look-alike counts are not available for this agent." };

  // ---- registration file: what the agent's file claims, beside its registry. Absent: a chain the step does not read; null: not read.
  const registrationFile = entry.registrationFile === undefined ? registrationFileFlag(chain, "", undefined) : (entry.registrationFile ?? registrationFileFlag(chain, "", null));

  return { first_seen: firstSeen, ownership_changes: ownership, revoked_feedback: revoked, fleet, registration_file: registrationFile };
}
