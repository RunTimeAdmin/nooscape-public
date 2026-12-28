# Decision record: a daily record of where x402 sellers ask to be paid

**Asked:** 2026-12-16 (UTC), by the operator, in chat: a design for a daily record of x402 sellers and their payee addresses.
**Status:** approved as written by the operator on 2026-12-16 (the hosts Nooscape already lists, the limits below, the 50-host stop). Stage 1 is built: the step and its tables. Nothing public reads them.
**Adds:** one worker step, two tables (migration 0065; the production log was read on 2026-12-16 and ended at 0064), the payee record's limits on `/checker`. Later, a payee fact on `/check`.
**Does not change:** which agents are listed, any evidence level, any score (there are none), the x402 rails Nooscape is paid on.

## What it is for

Before an agent pays, it knows a web host, a network and the address the host asks it to pay. Nooscape could answer with dated facts: this host has asked for this address since 3 January; or, it asked for another address until yesterday. No verdict. A changed address can be a new wallet, a new payment provider or a takeover, and the record cannot tell them apart.

## The source: the sellers, not Coinbase's directory

The first idea was to copy Coinbase's public x402 directory every day. It is easy to read (51,751 resources on 4,003 hosts in 65 seconds), but the [Coinbase Developer Platform terms](https://www.coinbase.com/legal/developer-platform/terms-of-service) (last modified 23 June 2026) bar collecting, caching or storing data reached through their tools beyond the purposes they allow, recording it with automated programs, and sharing it with third parties without written authorization. The directory is served from their platform, so this design assumes the terms apply and does not use it.

Sellers publish the same fact themselves. A host that takes x402 payments answers an unpaid request with a 402 that states the network, the amount and the payee. That is the primary source, and it costs nothing to read.

## What a sample showed (2026-12-16)

| Check | Result |
|---|---|
| Distinct hosts among the 68,880 agents in the 15 December export | 1,266 |
| Random sample that was asked for `/.well-known/x402` | 150 |
| Served a JSON file there | 21 |
| Led from that file to a 402 with a readable payee | 16 (11%) |

That suggests about 135 hosts at the start, with a likely range of 80 to 210. **This is small.** It covers sellers already in Nooscape, not the wider x402 market. `/.well-known/x402` is also a habit and not a standard: the files in the sample had many shapes, so a host can take payments and still be missed.

## How it would work

1. **Find.** For each distinct host of a listed agent, read `https://<host>/.well-known/x402`. From it take the first resource on the same host that answers a plain GET with a readable 402, trying at most three. Pin that resource. A host with none is asked again after 30 days.
2. **Watch.** Once a day, request each pinned resource without paying, and keep the network and payee of every payment option in the 402.
3. **Record.** A payee not seen before on that host and network is a new row with today's date. One seen before gets a new last-seen date.

One pinned resource a host is deliberate: a host can use different payees on different routes, and comparing one route with another would report a change that never happened. The cost is that a payee used only on another route is unknown to us. The answer must then say "not seen on the resource we read", and never "wrong".

If a pinned resource stops answering with a 402 for 7 days, the step finds and pins another, and the record starts again for that host. Rows from two resources are never compared.

## Limits the operator is asked to approve

| | Proposed limit |
|---|---|
| Requests | GET only, never with a payment. At most 16 hosts a run, a run at most every 30 minutes, one request at a time, at most 1 a second to a host, no new request after 45 seconds. |
| Per host | At most 5 requests on a day it is searched (robots.txt, the x402 file, three resources), otherwise 2 a day (robots.txt and the pinned resource). robots.txt is read first and obeyed. |
| Each request | The existing safe fetch: https only, public addresses only, 5 seconds, 256 KiB, the `Nooscape-Checker` user agent. A redirect to another host is not followed. |
| Failures | A search that fails is tried again after 6 hours, at most 5 times in a row, then after 30 days. A pinned resource that fails is asked again the next day. |
| Payees kept | At most 20 a host and network. Past that the host is marked "changes often" and no more are added. |

At 16 hosts a run the capacity is 768 a day, so the first search takes about two days. `/checker` would state these limits before the first run, held by a test.

**One change to the safe fetch.** It keeps 1,024 characters of each response header. x402 version 2 carries the terms in the `PAYMENT-REQUIRED` header, which can be longer (Nooscape's own was about 3.9 KB). That one header would be kept up to 8 KB. A longer one is recorded as unreadable, not cut.

## Storage

- `x402_hosts`: host, pinned resource, status (`found`, `none_found`, `failed`, `changes_often`), tries, last try, last good read.
- `x402_host_payees`: host, pinned resource, network, payee, first seen, last seen.

Both compare text exactly (a binary collation), because Solana addresses differ by case alone; EVM addresses are stored in lower case. Amounts, descriptions and the rest of the 402 are not kept. A host that is suppressed or leaves the directory is no longer read.

A payee that goes away and returns shows one first date and one last date, without the gap.

## What can go wrong

- **A seller shows us a different address.** Our user agent is public, so a dishonest host can do this. The record says what the host told Nooscape. It is not proof of what a buyer sees.
- **A host taken over before we first read it** looks normal. The record only helps with changes after the first date.
- **A false alarm harms an honest seller.** Two daily readings in a row must agree before a new payee is shown as a change. Every answer carries both dates and the caveat.
- **A request does something.** A GET should be harmless, but a badly built endpoint may act on one. Only resources the host itself publishes are asked, and any answer other than a 402 is discarded.

## Stages

1. **Record only.** The step, the tables, the `/checker` text, the tests. Nothing public reads the tables.
2. **Look at the data after 30 days:** hosts watched, real changes, false ones.
3. **If it holds up, show it:** `/check` with a `url`, and optionally a `pay_to`, returns the payees seen and their dates. Then the small x402 client package.

Stage 2 is a stop. If fewer than about 50 hosts are watched, or most changes are noise, the step is removed and nothing public has to be undone.

## The questions put to the operator

1. **Coverage.** Start with hosts already in Nooscape (recommended), or first write to Coinbase for permission to use the directory? Permission would raise the hosts from about 135 to about 4,000, and both can run at once. PayAI also publishes a directory. A word search of its terms found no scraping or redistribution clause, which is not a legal reading.
2. **Limits.** Are the limits above acceptable?
3. **The stop.** Is 50 hosts after 30 days the right line?

## How this was checked

Read-only, from the operator's machine: Coinbase's directory was read in full once and in part twice, for counts only, and no copy was saved. After the terms were read, the sample above was taken from the sellers' own hosts. No payment was made. The sample did not read robots.txt first; the step would.

## Stage 1, as built

`server/x402Payees.ts` reads a host's x402 file and a 402 (pure); `server/x402PayeesStep.ts` is the step, run by the worker after the claims step; the tables are `x402_hosts` and `x402_host_payees` (`drizzle/0065_x402_payees.sql`). `/checker` states the limits, held by `server/checkerPage.test.ts`.

- **Which hosts.** Those of the agents listed on the chains the API serves, the same rule as the daily export: 1,275 on production on 2026-12-16. The off-chain catalogues hold about 67,000 more hosts. They are left out, because they were not part of what was approved. At this pace a first search of them would take about three months.
- **No redirect is followed** from the x402 file or a paid address, not only none to another host.
- **A resource the file says takes POST is not asked.** The step sends only GET, so a seller with nothing but POST resources is recorded as `none_found`.
- **One network name is not matched to another.** A host that moves from x402 version 1 (`base`) to version 2 (`eip155:8453`) gets new rows, on a network not seen before. It must not be shown as a changed payee.
- **The two readings.** A payee seen on one day has the same first and last date, so stage 3 can tell one reading from two with no further column.

**A trial of the real step** on the same 150 hosts, from the operator's machine into a throwaway database, on 2026-12-16: 12 found, 99 with nothing, 39 that did not answer properly and would be tried again. Two of those answered minutes later. So expect about 100 to 120 hosts at first, a little under the estimate above, and 50 remains the stop.

Turning it off is a revert of the one line in `server/ingestion/worker.ts`. Removing the record is in the migration's header.
