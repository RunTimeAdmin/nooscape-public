# Nooscape: what is open

Sorted on 2026-12-09. One line for each thing still open. The full record of every earlier item, numbered 1 to 206, is in [todo-archive.md](todo-archive.md), and a number in brackets below points there. Add new items here in a line or two, with a link to their record, and delete the line when the work is merged and deployed.

## To build

- [ ] A weekly page and share card, "This week in agent registries", built from the census data: new agents per chain, the largest single-wallet fleets, the mismatches found.
- [ ] `pay_to` follow-ups: the owner read (the draft ERC-8478's `owner-only`), a read budget of its own, and `pay_to` in the x402 listing's input schema, `examples/preflight-policy.ts` and `nooscape-mcp` [195].
- [ ] The x402 payee record (`docs/approvals/2026-12-16-x402-seller-payees.md`): 30 days after its deploy, count the hosts watched and the real changes. Fewer than about 50 hosts, or mostly noise: remove the step. Otherwise ask the operator about stage 3, the fact on `/check`.
- [ ] The rest of `/developers` in plain words; its deeper sections still use the internal terms [172].
- [ ] `verify-live` renders no page, so a page that crashes on a new answer shape passes it, and it does not call the chains endpoint [76, 141].
- [ ] The Today block on the Solana census report (three registries), and a history of the blocks [190].
- [ ] AgenC: a reviewed flip to a daily schedule (a new migration number; ask for the migration log first) [139].
- [ ] The outside audit of 2026-11-05: R12 (the shared deadline helper) and its family, R13, R14 and the leads in the order the record gives [176].
- [ ] The verifier in Python, and a snippet on each reviewed record [178].
- [ ] The cause of the hung test under vitest 5, before taking that major [85].
- [ ] Claims on Solana and for a whole fleet are not built [101].
- [ ] Left from the data access stages: payment from an undeployed contract wallet (ERC-6492), a receipt reader and a gas-loss budget [108, 165]; several webhooks for one key, replay, a management page, and BNB and Solana feedback events [109].

## Waiting on the operator

- [ ] Claims are built and switched off on Base, Ethereum, Monad, Gnosis and Celo. Each waits on his reading of its Privacy sentence and his word on the switch [147, 158, 186, 201].
- [ ] His calls on the chain pages already live: the names shown, the titles and colours of the Ethereum, Monad and Celo pages [143, 155, 199].
- [ ] Whether the listing rules are right for Arc and for Ethereum; the census reports say what the rules did, not whether they fit [119, 146].
- [ ] Growing Tier 3 with outside operators: his choice among options B to E. Recheck the Tier 3 record before 6 January 2027 [173].
- [ ] R18 of the 2026-11-05 audit: whether to store the cleaned name [176].
- [ ] The two public A2A registries: written permission at a2aregistry.org and a reuse licence at api.a2a-registry.org, then fresh runs of both to clear the copies [189, 192].
- [ ] Agenstry: his evidence check and "Publish reviewed run" for the latest run [188].
- [ ] A design partner for the pre-flight check: the outreach and the offer [175].
- [ ] `nooscape-mcp` on Smithery, which answered 403 when it created the server [110].
- [ ] Showing BNB Chain's ratings figure [130].

## Not checked since October or early November

These archive items still read as open but have not been looked at since. Each is done, folded into a line above, or still open. Go through them once, and move any that are still open into a section above: 14, 41, 44, 45, 70, 71, 72, 80, 86, 87, 90, 97, 98, 112, 113, 116, 117, 126, 138, 140, 142, 153, 161, 162, 163, 165, 166, 171, 177.

## Guardrails

- No arbitrary public fetch URLs: a source needs an approved hostname boundary, and the informational checks and the name reads ask only addresses that an approved source's reviewed records or registrations name (and, on the host of a listed on-chain agent, its x402 file and at most three paid addresses that file lists), through the shared safe fetch, within the limits in the 2026-10-15 decision record.
- Fetches are bounded, parse only metadata, and never execute discovered agent tools.
- Raw payloads use content-addressed immutable object references; the relational database stores provenance, hashes, and normalized projections.
- A record does not become publicly trusted solely because it was discovered.
