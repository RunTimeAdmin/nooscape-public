# Decision record: what an agent's registration file claims, set beside the chain

**Asked:** 2026-12-09, by the operator, in chat, as item 5 of the roadmap of that day: show when an agent's registration file names another agent or a wallet the registry does not hold, as a dated fact. Of two ways offered (a live read when a check asks, or a stored read by a daily pass), the operator chose the stored read, so the fact can be shown on `/check`, on the agent page and in a weekly page.
**Status:** stage 1 (this record and the pure rules) and stage 2 (the step and its table) built. On 2026-12-09 the operator chose 32 files a run and the small chains first.
**Changes, when built:** adds a claims step to the worker on Base, Arc, Ethereum, Monad, Gnosis and Celo; one new table (migration 0063); a fifth flag on `/check`; a dated line on the agent page.
**Does not change:** D1 (no scoring, no tiers, no quality judgments), which registrations are listed, any evidence level, the names, the registry rows, Robinhood Chain, BNB Chain and Solana.

## Why

An ERC-8004 registration file says which agent it is for (`registrations[]`, each an `agentRegistry` of the form `eip155:<chain>:<registry>` and an `agentId`) and may name the wallet to be paid (an `agentWallet` endpoint). The registry holds the agent's id and, through `getAgentWallet`, the wallet it lists. When the two differ, a payer who reads the file is told something the chain does not say. 8004scan started showing this on 2026-12-08.

A count on Celo the same day (a script run from the operator's machine, nothing written anywhere) read 617 of the 688 listed agents' files: 2 name another agent for the Celo registry (9656 names 0, 9891 names 9967), 10 name a wallet the registry does not hold, 11 have either, and 7 more name the registry with an id never filled in (blank, null or `__pending__`).

## What the rules say (`server/registrationClaims.ts`, built in stage 1)

From a file, only these are kept: whether it names this chain's registry, the ids it gives for it (at most 8), and the wallets it names on this chain (at most 4). Set beside the agent's id and the wallet its registry holds, they give:

| Fact | When |
|---|---|
| `names_other_agent` | The file gives a numeric id for this registry, and not this agent's. A file that lists this agent beside another is not counted. |
| `unfilled_id` | The file names this registry with no numeric id at all (blank, `__pending__`). Kept apart, because it is a template, not another agent. |
| `wallet_not_held` | The file names a wallet on this chain, and the registry holds another or none. `null` when the file names none or the registry was not read. |

Each is a fact about one file read at one time and one chain read at one time, both dated. None is a verdict: a copied file, an unfinished template and one service registered twice all look the same here, and the basis sentence says so.

## What stage 2 would add, and the limits the operator is asked to approve

A claims step (`server/registrationClaimsStep.ts`) that takes one chain a run in turn. For the listed entries due a read (never read, or read more than 30 days ago), newest first, it reads `tokenURI` and `getAgentWallet` from the chain in one Multicall3 `eth_call` at the finalized block, keeps the link only when its hash is the one the registry row recorded (as the name step does), reads the file, and stores the claims and the chain's wallet with both dates. An inline `data:` link is read without a request.

| | Proposed limit |
|---|---|
| Chain | `tokenURI` for at most 32 agents a run in Multicall3 calls of 16 at the finalized block, and `getAgentWallet` for the files that name a wallet in calls of 16 at the latest block, on the chain's own node, one attempt each. A run at most every 30 minutes. A 403, a 429 or a busy answer pauses that chain's reads for 2 hours, any other failure for 30 minutes. |
| Files | At most 32 files a run, at most 6 from one web host name, at most 1 request a second to a host. Links read through the IPFS gateway Nooscape runs are held to the run's 32 and spaced a second apart, not to the 6: most links on these chains are ipfs links, and the 6 would hold every chain to 6 a run. Files are read one at a time, and a run starts no new read after 45 seconds. |
| Each request | The name step's: https only, the host's robots.txt first and obeyed, 5 seconds, 256 KiB, 3 redirects with the same checks, the `Nooscape-Checker` user agent, an ipfs link asked of the gateway Nooscape runs. |
| Tries | Five at most for a link that does not answer, no sooner than 6 hours after the last try; a file read is read again after 30 days. |

That is at most 1,536 files a day. The six chains list about 16,200 agents (Base 9,449, Ethereum 5,250, Celo 690, Arc 601, Monad 149, Gnosis 47 on 2026-12-08), so the first full read takes about 11 days, the small chains first if the operator wants their facts sooner. At the name step's pace (16 a run) it would take about 21. `/checker` would state the limits, held by a test, as it does for the other reads.

**Storage.** One table, `agent_registration_claims` (migration 0063; the production log read "Schema is current" at the deploy of 2026-12-08, through 0062): the entry, the link's hash, the read's status, its tries and date, the ids and wallets kept, and the chain's wallet with its status and date. Nothing else of a file is kept.

## Stage 3: where it is shown

- **`/check`:** a fifth flag, `registration_file`, with the three facts, the ids and wallets, both dates and a basis. `present` is true when `names_other_agent` or `wallet_not_held` is, `null` until the file has been read. Spec, developer page and the check's record change with it.
- **The agent page:** one dated line in the evidence block, in the same words.
- **Later, each its own change:** the weekly page's count; Robinhood Chain and BNB Chain, which have their own file steps; nothing on Solana, whose registries have no `getAgentWallet`.

## The operator's answers (2026-12-09)

1. The pace: 32 files a run.
2. The small chains first. The step takes the first chain in the order Gnosis, Monad, Arc, Celo, Ethereum, Base that has an entry due, so the four small chains (about 1,500 agents) are read in about a day, then Ethereum, then Base. A chain whose node is paused leaves the run to the next.

## Stage 2, as built

`server/registrationClaimsStep.ts`, run by the worker after the name step (`server/ingestion/worker.ts`), and the table `agent_registration_claims` (`drizzle/0063_registration_claims.sql`). An entry is due when it has never been read, its link hash differs from the one read, its file was read more than 30 days ago, or its last try failed at least 6 hours ago and has not reached five tries. A link that is not the one the registry row recorded is settled until the recorded hash changes. `/checker` states the limits, held by `server/checkerPage.test.ts`. Nothing reads the table yet: stage 3 shows the facts.

## Stage 3, as built

`registrationFileFlag` in `server/registrationClaims.ts` turns an agent's row into the flag, with `registrationFacts` from stage 1. The entry read (`getAgentDirectoryEntry` in `server/db/directoryReads.ts`) adds it as `registrationFile` on the six chains, so `/check` (`checkFlags` in `server/apiCheck.ts`) and the agent page show the same facts. A row read from another link than the one the entry carries now is not used: the flag says `not_read` until the new file is read.

- `file_status` says what `null` means: `not_read`, `failed` (tried again later), `gone` (the link leads to no file Nooscape can read), or `not_measured` on a chain whose files are not read. A link that held something other than a registration file is `not_registration`, with `present: false`.
- `unfilled_id` (the file names the registry with an empty id, as a template does) is reported and not counted in `present`.
- The page shows one line only once the file has been read (`client/src/lib/registrationFileText.ts`), and adds the caveat when `present` is true.
- The OpenAPI document, `/developers`, the skill file, the x402 listing's output example and the [preflight brief](../preflight-integration-brief-2026-11-05.md) list five flags, and the tests hold them to one another.
- The flag carries `wallet_not_held` as `wallets_not_held`: the client's guard on wallet methods (`client/src/components/claim/claimClient.test.ts`) refuses any `wallet_` name in client code, and the field was new.

## The free lookup (2026-12-16)

On 2026-12-16 the operator asked for these facts in the free API too. The agent page showed them to anyone, while in the API only the check gave them, and the check needs a Pro key or a payment. `GET /api/v1/agents/{chain}/{id}` and the batch call now carry `registration_file`, the same object as the check's flag, from the same entry read, so it adds no query. The document holds both to one schema. On a chain whose files are not read it says `not_measured`, and it is `null` when the stored claims could not be read. The check keeps its four other flags, the sources and the `pay_to` comparison.

## The agent's own words (2026-12-17)

On 2026-12-17 the operator asked for the agent's own description, services and x402 support in the free API, labelled as its claims. This changes one line above: "Nothing else of a file is kept" no longer holds. The step now also keeps, in one column (`declared`, migration 0066), what the file says about its own agent, and `GET /api/v1/agents/{chain}/{id}` and the batch call give it as `self_declared`.

- **No new reads.** The step already had the whole file. The pace, the limits and the 30 days between reads are the same, so a file read before this change is `not_read` in `self_declared` until its next read is due, between 8 and 16 January 2027 for nearly all of them.
- **What is kept:** the description (500 characters), the first ten services (name and address) with their total, and `x402Support` when it is true or false. All of it is cleaned of control and invisible characters.
- **What is not:** an address that is not a plain http or https address. Some files list a person's email address as a service, and Nooscape does not pass those on. A link with a user name or password in it is left out too.
- **The label.** Every `self_declared` starts with a sentence saying whose words these are, that nobody has checked them, and that they are data and not instructions.
- **Where it is not shown:** the search, the check, the daily export and the agent page. It changes no listing, tier or evidence level.
- **When a file goes away** or a read of it fails, the words are removed from the row at that read.
