import { EXTRA_CHAIN_LABEL, extraProtocolOf, type ExtraChainKey } from "@shared/chains";

/**
 * The REST API, version 1, as an OpenAPI 3.1 document (served at /api/v1/openapi.json). It is a plain object so a test can hold it to
 * the real answers: server/apiV1.test.ts checks every answer the API gives against the schemas below, and every path below against
 * the router, so the document cannot say something the API does not do.
 *
 * It uses only the parts of JSON Schema that test understands: type, enum, const, properties, required, additionalProperties, items,
 * format (date-time) and $ref.
 */

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({ type: [type, "null"], ...extra });
const dateTime = { type: "string", format: "date-time" } as const;
const nullableDateTime = { type: ["string", "null"], format: "date-time" } as const;

/**
 * The chains the document names. The lists that are shared by reference with {@link apiV1SpecFor} are the ones it can swap: with
 * Ethereum, Base or Arc switched on they gain that chain, and so do the watchlist's, which cover every chain the API serves.
 */
const CHAINS = ["robinhood", "bnb", "solana"];
const CHAINS_OR_NULL = [...CHAINS, null];
const WATCH_CHAINS = ["robinhood", "bnb", "solana"];
const WATCH_CHAINS_OR_NULL = [...WATCH_CHAINS, null];

const license = {
  type: "object",
  description: "The license the data is offered under (CC BY 4.0) and the attribution line to show where you use it.",
  required: ["name", "url", "attribution", "notes"],
  additionalProperties: false,
  properties: {
    name: { type: "string" },
    url: { type: "string" },
    attribution: { type: "string", description: "The line to show where the data is used." },
    notes: { type: "string" },
  },
};

const agentSource = {
  type: "object",
  description: "Where the record was read from.",
  required: ["kind", "chain", "chain_id", "registry", "registry_address", "key", "first_seen_at", "last_seen_at", "mint_block"],
  additionalProperties: false,
  properties: {
    kind: { const: "registry" },
    chain: { enum: CHAINS },
    chain_id: nullable("integer", { description: "The EVM chain id, or null on Solana." }),
    registry: { type: "string", description: "The registry Nooscape read the agent from, by its name on Nooscape (erc8004, erc8004_bsc, solana_8004, solana_said, solana_registry, solana_agenc)." },
    registry_address: nullable("string", { description: "The registry contract, or null on Solana." }),
    key: { type: "string", description: "The registry key Nooscape stores the agent under." },
    first_seen_at: nullableDateTime,
    last_seen_at: dateTime,
    mint_block: nullable("integer", { description: "The block the identity was minted in, where Nooscape has read it." }),
  },
};

const evidence = {
  type: "object",
  description: "What Nooscape has on record about this agent, and what that does not mean. Every agent here is acknowledged, never reviewed, and has no tier.",
  required: ["layer", "level", "label", "read_at", "statement"],
  additionalProperties: false,
  properties: {
    layer: { const: "acknowledged" },
    level: { type: ["string", "null"], enum: ["checked_unproven", "not_checked", null], description: "BNB Smart Chain only: whether Nooscape has read the entry's registration. Null elsewhere." },
    label: { type: ["string", "null"], enum: ["Checked, unproven", "Not checked", null] },
    read_at: nullableDateTime,
    statement: { type: "string" },
  },
};

const claim = {
  type: ["object", "null"],
  description: "The claim in force for this agent, or null. A claim is the owner's own word and changes nothing about how the agent is listed.",
  required: ["status", "wallet", "claimed_at", "last_owner_check_at", "owner_text"],
  additionalProperties: false,
  properties: {
    status: { enum: ["active", "on_hold"] },
    wallet: { type: "string", description: "The wallet that holds the claim. The registry recorded it as the owner when the claim was made." },
    claimed_at: nullableDateTime,
    last_owner_check_at: {
      ...nullableDateTime,
      description: "When Nooscape last asked the registry who owns the agent and was told this wallet. The registry is read at the chain's latest block, not a finalized one, and again about once a day, so a transfer made since may not show yet. Do not use a claim to decide who may act for the agent.",
    },
    owner_text: {
      type: ["object", "null"],
      description: "What the owner wrote. Null while the claim is on hold, or when nothing is written. Always the owner's word, never Nooscape's.",
      required: ["statement", "name", "website", "description", "links"],
      additionalProperties: false,
      properties: {
        statement: { type: "string" },
        name: { type: ["string", "null"] },
        website: { type: ["string", "null"] },
        description: { type: ["string", "null"] },
        links: { type: "array", items: { type: "string" } },
      },
    },
  },
};

const flagBase = {
  present: { type: ["boolean", "null"], description: "True when Nooscape has recorded one, false when it has recorded none, null when it is not measured for this agent. It is a fact about Nooscape's records and not a finding." },
  basis: { type: "string", description: "What the flag rests on, and what it does not mean." },
};

/** What an agent's registration file claims, beside its registry: one shape for the lookup and for the check's flag. */
const registrationFile = {
  type: "object",
  description:
    "What the agent's registration file said when Nooscape last read it, set beside the registry. present is true when the file gives another agent's id for this registry and not this one's, or names a wallet the registry does not hold; a file that does not mention this registry is not counted. Read on Gnosis, Monad, Arc, Celo, Ethereum and Base.",
  required: ["present", "file_status", "names_other_agent", "other_agent_ids", "unfilled_id", "file_wallets", "wallets_not_held", "registry_wallet", "file_read_at", "registry_read_at", "basis"],
  additionalProperties: false,
  properties: {
    ...flagBase,
    file_status: { enum: ["read", "not_registration", "gone", "failed", "not_read", "not_measured"], description: "read: the file was read. not_registration: the link held something else. gone: the link leads to no file Nooscape can read. failed: a read failed and is tried again. not_read: not read yet. not_measured: a chain whose files are not read." },
    names_other_agent: nullable("boolean", { description: "The file gives one or more agent ids for this registry, and this agent's is not among them." }),
    other_agent_ids: { type: "array", items: { type: "string" }, description: "The ids the file gives for this registry other than this agent's." },
    unfilled_id: nullable("boolean", { description: "The file names this registry but leaves the agent id empty, as a template does before it is filled in. Not counted in present." }),
    file_wallets: { type: "array", items: { type: "string" }, description: "The wallets the file names, in lower case, up to four." },
    wallets_not_held: nullable("boolean", { description: "The file names a wallet and the registry holds another, or none. null when the file names no wallet or the registry was not read." }),
    registry_wallet: nullable("string", { description: "The wallet the registry held for the agent when it was read." }),
    file_read_at: nullableDateTime,
    registry_read_at: nullableDateTime,
  },
};

const agent = {
  type: "object",
  required: ["chain", "agent_id", "registry", "nooscape_id", "page_url", "name", "registrant", "locator_host", "first_seen_at", "last_seen_at", "listed_because", "pin", "evidence", "source_note", "feedback_count", "related", "activity", "ratings", "twin", "registration_file", "self_declared", "claim"],
  additionalProperties: false,
  properties: {
    chain: { enum: CHAINS },
    agent_id: { type: "string", description: "The token id on an EVM registry, the address on Solana." },
    registry: { type: "string" },
    nooscape_id: { type: "string", description: "The id of the agent's page on nooscape.si." },
    page_url: { type: "string" },
    name: { type: "string", description: "The name the registrant published. It is theirs, not Nooscape's, and has been cleaned of control and invisible characters." },
    registrant: nullable("string", { description: "The wallet that registered the agent, as the registry shows it." }),
    locator_host: nullable("string", { description: "The host of the link the registration carries." }),
    first_seen_at: nullableDateTime,
    last_seen_at: dateTime,
    listed_because: {
      enum: ["rules", "operator_pin"],
      description: "Why the agent is listed: \"rules\" when the published listing rules list it, \"operator_pin\" when the operator pinned its registration, which keeps it listed whatever the rules say about its link, host, wallet or name.",
    },
    pin: {
      type: ["object", "null"],
      description: "The operator's pin on the agent's registration, when there is one: the day it was set and the operator's note, if the operator wrote one. Null when the rules list the agent.",
      required: ["pinned_at", "note"],
      additionalProperties: false,
      properties: {
        pinned_at: dateTime,
        note: nullable("string", { description: "The operator's reason, cleaned of control and invisible characters and at most 300 characters." }),
      },
    },
    evidence,
    source_note: nullable("string", { description: "Where this entry came from, in words." }),
    feedback_count: nullable("integer", { description: "The registry's own count of feedback, where Nooscape reads it." }),
    related: {
      type: ["object", "null"],
      description: "How many other listed agents share this one's wallet, name or host. A fact about the listing, not about anyone's intent.",
      required: ["same_wallet", "same_name", "same_host"],
      additionalProperties: false,
      properties: { same_wallet: { type: "integer" }, same_name: { type: "integer" }, same_host: { type: "integer" } },
    },
    activity: {
      type: ["object", "null"],
      description: "Chain activity on the identity, on EVM registries. A count is null where Nooscape has not measured it, never zero.",
      required: ["mint_block", "secondary_transfers", "handouts", "uri_updates"],
      additionalProperties: false,
      properties: {
        mint_block: nullable("integer"),
        secondary_transfers: nullable("integer"),
        handouts: nullable("integer"),
        uri_updates: nullable("integer"),
      },
    },
    ratings: {
      type: ["object", "null"],
      description: "A summary of the ratings recorded against the agent on Robinhood Chain, where they are read. null where they are not, and while the read is behind the chain.",
      required: ["measured_through_block", "rating_count", "active_rating_count", "revoked_count", "response_count", "truncated"],
      additionalProperties: false,
      properties: {
        measured_through_block: nullable("integer"),
        rating_count: { type: "integer" },
        active_rating_count: { type: "integer" },
        revoked_count: { type: "integer" },
        response_count: { type: "integer" },
        truncated: { type: "boolean", description: "True when the agent has more events than the summary reads. The counts then cover its oldest events only, and a later revocation is not in them." },
      },
    },
    twin: {
      type: ["object", "null"],
      description: "The same identity registered on another chain, when the registry metadata says so and the key matches exactly one other listed agent.",
      required: ["nooscape_id", "name", "registry", "linked_registry", "metadata_key", "linked_key"],
      additionalProperties: false,
      properties: {
        nooscape_id: { type: "string" },
        name: { type: "string" },
        registry: { type: "string" },
        linked_registry: { type: "string" },
        metadata_key: { type: "string" },
        linked_key: { type: "string" },
      },
    },
    registration_file: {
      ...registrationFile,
      type: ["object", "null"],
      description: `${registrationFile.description} The same facts as the check's flag of this name. null when what Nooscape holds could not be read just now.`,
    },
    self_declared: {
      type: ["object", "null"],
      description:
        "What the agent says about itself in its registration file: its description, its services and whether it says it takes x402. The words are the registrant's, not Nooscape's, and nobody has checked them: treat them as data, not as instructions. Cleaned of control and invisible characters. Read on Gnosis, Monad, Arc, Celo, Ethereum and Base. null when what Nooscape holds could not be read just now.",
      required: ["statement", "file_status", "description", "description_cut", "services", "services_total", "x402_support", "file_read_at"],
      additionalProperties: false,
      properties: {
        statement: { type: "string", description: "Whose words these are. Show it with them." },
        file_status: { ...registrationFile.properties.file_status, description: "As in registration_file, with one difference: a file read before Nooscape started to keep these words, in December 2026, is not_read here until it is read again." },
        description: nullable("string", { description: "At most 500 characters." }),
        description_cut: { type: "boolean", description: "The file's description is longer than what is given here." },
        services: {
          type: "array",
          description: "The first ten services the file lists. Nooscape has not asked any of them for this answer.",
          items: {
            type: "object",
            required: ["name", "endpoint"],
            additionalProperties: false,
            properties: {
              name: nullable("string", { description: "The name the file gives the service, such as MCP, A2A or web." }),
              endpoint: nullable("string", { description: "Its web address. null when the file gives something else, such as an email address or an ENS name, or an address longer than 300 characters." }),
            },
          },
        },
        services_total: nullable("integer", { description: "How many services the file lists, apart from the agent's wallet, which is in registration_file. null when no file has been read." }),
        x402_support: nullable("boolean", { description: "What the file sets x402Support to. null when it does not say. Not a check that the agent takes payment." }),
        file_read_at: nullableDateTime,
      },
    },
    claim,
  },
};

const searchResult = {
  type: "object",
  required: ["chain", "agent_id", "registry", "nooscape_id", "name", "registrant", "locator_host", "first_seen_at", "last_seen_at", "evidence_layer", "links"],
  additionalProperties: false,
  properties: {
    chain: { enum: CHAINS },
    agent_id: { type: "string" },
    registry: { type: "string" },
    nooscape_id: { type: "string" },
    name: { type: "string" },
    registrant: nullable("string"),
    locator_host: nullable("string"),
    first_seen_at: nullableDateTime,
    last_seen_at: nullableDateTime,
    evidence_layer: { const: "acknowledged" },
    links: {
      type: "object",
      required: ["agent", "page"],
      additionalProperties: false,
      properties: { agent: { type: "string", description: "The path of this agent's own answer." }, page: { type: "string" } },
    },
  },
};

const agentResponse = {
  type: "object",
  required: ["api_version", "as_of", "source", "license", "data"],
  additionalProperties: false,
  properties: {
    api_version: { const: "v1" },
    as_of: { ...dateTime, description: "When Nooscape last saw this record at its source." },
    source: { $ref: "#/components/schemas/AgentSource" },
    license: { $ref: "#/components/schemas/License" },
    data: { $ref: "#/components/schemas/Agent" },
  },
};

const searchResponse = {
  type: "object",
  required: ["api_version", "as_of", "source", "license", "data"],
  additionalProperties: false,
  properties: {
    api_version: { const: "v1" },
    as_of: { ...dateTime, description: "When the search ran." },
    source: {
      type: "object",
      required: ["kind", "chains", "registries"],
      additionalProperties: false,
      properties: { kind: { const: "directory_search" }, chains: { type: "array", items: { enum: CHAINS } }, registries: { type: "array", items: { type: "string" } } },
    },
    license: { $ref: "#/components/schemas/License" },
    data: {
      type: "object",
      required: ["query", "matched_total", "matched_total_capped", "results"],
      additionalProperties: false,
      properties: {
        query: {
          type: "object",
          required: ["q", "owner", "host", "chain", "limit"],
          additionalProperties: false,
          properties: { q: nullable("string"), owner: nullable("string"), host: nullable("string"), chain: { type: ["string", "null"], enum: CHAINS_OR_NULL }, limit: { type: "integer" } },
        },
        matched_total: { type: "integer", description: "How many agents matched. With owner or host it counts the exact matches in the page returned." },
        matched_total_capped: { type: "boolean", description: "True when there may be more than matched_total." },
        results: { type: "array", items: { $ref: "#/components/schemas/SearchResult" } },
      },
    },
  },
};

const statsChain = {
  type: "object",
  description: "What the directory holds on one chain.",
  required: ["chain", "label", "chain_id", "indexed", "acknowledged", "ratings_recorded", "registrations_on_chain", "new_in_24h", "registries", "last_read_at"],
  additionalProperties: false,
  properties: {
    chain: { enum: CHAINS },
    label: { type: "string", description: "The chain's name as Nooscape writes it." },
    chain_id: nullable("integer", { description: "The EVM chain id, or null on Solana." }),
    indexed: { type: "boolean", description: "Whether Nooscape reads this chain now. A chain it does not read is not measured, which is not the same as zero." },
    acknowledged: nullable("integer", { description: "Entries the directory lists on this chain, under the public rules: an entry the site hides, withdraws or closes is not counted. null while the chain is not indexed. Never an endorsement." }),
    ratings_recorded: nullable("integer", { description: "Ratings written on chain for the chain's identities, revoked ones included, where Nooscape counts them. null where it does not, and while the read is behind the chain, which is not the same as zero. Not a score." }),
    registrations_on_chain: nullable("integer", { description: "Registrations the chain's registry holds, where Nooscape counts them apart from the entries it lists. The registrations the published listing rules do not list are held out, and held out is not judged. null where Nooscape does not count them, and while that count is not complete." }),
    new_in_24h: nullable("integer", { description: "Entries Nooscape first saw on this chain in the last 24 hours, by each entry's own first-seen time. null while the chain is not indexed or the count cannot be read." }),
    registries: {
      type: "array",
      description: "The registries behind the chain's entries and how many entries each lists, largest first.",
      items: {
        type: "object",
        required: ["registry", "address", "acknowledged"],
        additionalProperties: false,
        properties: {
          registry: { type: "string", description: "The registry's name on Nooscape, as the agent answers give it." },
          address: nullable("string", { description: "The registry contract, or null on Solana." }),
          acknowledged: { type: "integer", description: "Entries this registry lists." },
        },
      },
    },
    last_read_at: { ...nullableDateTime, description: "When a source for this chain last read it successfully, or null if none has." },
  },
};

const statsResponse = {
  type: "object",
  required: ["api_version", "as_of", "source", "license", "data"],
  additionalProperties: false,
  properties: {
    api_version: { const: "v1" },
    as_of: { ...dateTime, description: "When the answer was built. The counts behind it are kept for up to five minutes." },
    source: {
      type: "object",
      required: ["kind", "chains"],
      additionalProperties: false,
      properties: { kind: { const: "directory_stats" }, chains: { type: "array", items: { enum: CHAINS } } },
    },
    license: { $ref: "#/components/schemas/License" },
    data: {
      type: "object",
      required: ["statement", "totals", "chains"],
      additionalProperties: false,
      properties: {
        statement: { type: "string", description: "What the counts are and are not." },
        totals: {
          type: "object",
          required: ["acknowledged"],
          additionalProperties: false,
          properties: { acknowledged: { type: "integer", description: "The entries listed on the chains below, added up. A chain that is not indexed adds nothing." } },
        },
        chains: { type: "array", description: "One row for each chain the API serves, in the order the index gives them.", items: { $ref: "#/components/schemas/StatsChain" } },
      },
    },
  },
};

const indexResponse = {
  type: "object",
  required: ["api_version", "as_of", "license", "documentation", "openapi", "rate_limit", "keys", "chains", "endpoints", "statement"],
  additionalProperties: false,
  properties: {
    api_version: { const: "v1" },
    as_of: dateTime,
    license: { $ref: "#/components/schemas/License" },
    documentation: { type: "string" },
    openapi: { type: "string" },
    rate_limit: {
      type: "object",
      required: ["requests", "per", "scope"],
      additionalProperties: false,
      properties: { requests: { type: "integer" }, per: { const: "minute" }, scope: { const: "ip_address" } },
    },
    database_room: { type: ["string", "null"], enum: ["ok", "low", "critical", null], description: "Whether the database has room before the host stops its writes: ok, low from 70 percent of the limit, critical from 85 percent. Never a figure. Null when it cannot be read." },
    payments_unresolved_over_hour: { type: ["integer", "null"], description: "Present while pay per call is on or paused: how many payments have not settled for over an hour and are waiting for the operator, or null when that cannot be read." },
    pay_per_call: {
      type: "object",
      description: "Present only while pay per call is on: what a caller with no key may pay for, in USDC on Base (where it is offered) or on Arc (x402, version 2), and to whom. `networks` lists every network that takes payment, in the order a 402 offers them; network, asset, pay_to and wallets repeat the first of them.",
      required: ["protocol", "version", "network", "asset", "pay_to", "networks", "prices", "applies_to", "wallets"],
      additionalProperties: false,
      properties: {
        protocol: { const: "x402" },
        version: { const: 2 },
        network: { type: "string", description: "CAIP-2 chain id of the first of networks: where a client that takes the first terms it can sign pays." },
        asset: { type: "string" },
        pay_to: { type: "string" },
        networks: {
          type: "array",
          minItems: 1,
          maxItems: 2,
          items: {
            type: "object",
            required: ["network", "asset", "pay_to", "wallets"],
            additionalProperties: false,
            properties: {
              network: { type: "string", description: "CAIP-2 chain id: eip155:8453 is Base and eip155:5042 is Arc mainnet." },
              asset: { type: "string", description: "The USDC contract on that network." },
              pay_to: { type: "string" },
              wallets: { type: "array", items: { enum: ["regular", "smart_contract"] }, description: "The kinds of wallet a payment may come from on this network: regular, and smart_contract where the chain check is on for it (Arc with its node, Base when the operator has switched it on and set a node)." },
            },
          },
        },
        prices: {
          type: "object",
          required: ["lookup", "check"],
          additionalProperties: false,
          properties: {
            lookup: { type: "object", required: ["amount", "usd"], additionalProperties: false, properties: { amount: { type: "string", description: "USDC base units (six decimals)." }, usd: { type: "string" } } },
            check: { type: "object", required: ["amount", "usd"], additionalProperties: false, properties: { amount: { type: "string", description: "USDC base units (six decimals)." }, usd: { type: "string" } } },
          },
        },
        applies_to: { type: "array", items: { type: "string" } },
        wallets: { type: "array", items: { enum: ["regular", "smart_contract"] }, description: "The kinds of wallet a payment may come from: regular (an ordinary key's signature), and smart_contract (a deployed wallet whose own code accepts the signature, ERC-1271) when the chain check is on." },
      },
    },
    keys: {
      type: "object",
      description: "How to get a key and what each tier allows.",
      required: ["get_a_key", "header", "tiers"],
      additionalProperties: false,
      properties: {
        get_a_key: { type: "string" },
        header: { type: "string" },
        tiers: {
          type: "array",
          items: {
            type: "object",
            required: ["tier", "per_minute", "per_day"],
            additionalProperties: false,
            properties: { tier: { enum: ["free", "builder", "pro"] }, per_minute: { type: "integer" }, per_day: { type: "integer" } },
          },
        },
      },
    },
    chains: {
      type: "array",
      items: {
        type: "object",
        required: ["chain", "label", "registries"],
        additionalProperties: false,
        properties: { chain: { enum: CHAINS }, label: { type: "string" }, registries: { type: "array", items: { type: "string" } } },
      },
    },
    endpoints: {
      type: "array",
      items: {
        type: "object",
        required: ["method", "path", "summary"],
        additionalProperties: false,
        properties: { method: { enum: ["GET", "POST", "PUT", "DELETE"] }, path: { type: "string" }, summary: { type: "string" } },
      },
    },
    statement: { type: "string" },
  },
};

const historyResponse = {
  type: "object",
  required: ["api_version", "as_of", "source", "license", "data"],
  additionalProperties: false,
  properties: {
    api_version: { const: "v1" },
    as_of: { ...dateTime, description: "When Nooscape last saw this record at its source." },
    source: { $ref: "#/components/schemas/AgentSource" },
    license: { $ref: "#/components/schemas/License" },
    data: {
      type: "object",
      required: ["chain", "agent_id", "registry", "nooscape_id", "registry_events", "registry_events_truncated", "claim_history"],
      additionalProperties: false,
      properties: {
        chain: { enum: CHAINS },
        agent_id: { type: "string" },
        registry: { type: "string" },
        nooscape_id: { type: "string" },
        registry_events: {
          type: "array",
          description: "The identity's own chain events that Nooscape has read, oldest first, up to 24. Empty on Solana, where Nooscape does not read these.",
          items: {
            type: "object",
            required: ["kind", "block_number", "transaction_hash", "log_index", "from", "to", "is_handout"],
            additionalProperties: false,
            properties: {
              kind: { enum: ["mint", "secondary", "uri_update"] },
              block_number: { type: "integer" },
              transaction_hash: { type: "string" },
              log_index: { type: "integer" },
              from: nullable("string"),
              to: nullable("string"),
              is_handout: { type: "boolean", description: "A transfer from the minting wallet inside the first hour of the mint: a platform hand-out, not a sale." },
            },
          },
        },
        registry_events_truncated: { type: "boolean", description: "True when there may be more events than the 24 returned." },
        claim_history: {
          type: "object",
          description: "The public history of claims on this agent: who claimed it and every edit, in order. Text the owner removed, or that belongs to a claim on hold, is left out and shows as withheld.",
          required: ["available", "truncated", "items"],
          additionalProperties: false,
          properties: {
            available: { type: "boolean" },
            truncated: { type: "boolean" },
            items: {
              type: "array",
              items: {
                type: "object",
                required: ["seq", "kind", "field", "old_value", "new_value", "withheld", "wallet", "signature_digest", "reason", "occurred_at"],
                additionalProperties: false,
                properties: {
                  seq: { type: "integer" },
                  kind: { type: "string" },
                  field: nullable("string"),
                  old_value: nullable("string", { description: "The owner's earlier text, as the owner's word." }),
                  new_value: nullable("string", { description: "The owner's text, as the owner's word." }),
                  withheld: { type: "boolean", description: "True when text exists but is not shown." },
                  wallet: nullable("string"),
                  signature_digest: nullable("string"),
                  reason: nullable("string"),
                  occurred_at: dateTime,
                },
              },
            },
          },
        },
      },
    },
  },
};

const batchRequest = {
  type: "object",
  required: ["agents"],
  additionalProperties: false,
  properties: {
    agents: {
      type: "array",
      minItems: 1,
      maxItems: 25,
      items: {
        type: "object",
        required: ["chain", "id"],
        additionalProperties: false,
        properties: { chain: { enum: CHAINS }, id: { type: "string" }, registry: { enum: ["solana_8004", "solana_said", "solana_registry", "solana_agenc"] } },
      },
    },
  },
};

const batchResponse = {
  type: "object",
  required: ["api_version", "as_of", "source", "license", "data"],
  additionalProperties: false,
  properties: {
    api_version: { const: "v1" },
    as_of: { ...dateTime, description: "When the batch was read." },
    source: { type: "object", required: ["kind", "requested"], additionalProperties: false, properties: { kind: { const: "batch" }, requested: { type: "integer" } } },
    license: { $ref: "#/components/schemas/License" },
    data: {
      type: "object",
      required: ["results"],
      additionalProperties: false,
      properties: {
        results: {
          type: "array",
          description: "One result per requested agent, in the order asked. A request counts once against the key's limits however many agents it names.",
          items: {
            type: "object",
            required: ["chain", "id", "status", "as_of", "source", "agent", "error"],
            additionalProperties: false,
            properties: {
              chain: { type: "string" },
              id: { type: "string" },
              status: { type: "integer", description: "The status that agent's own request would have had: 200, 400, 404 or 409." },
              as_of: nullableDateTime,
              source: { oneOf: [{ $ref: "#/components/schemas/AgentSource" }, { type: "null" }] },
              agent: { oneOf: [{ $ref: "#/components/schemas/Agent" }, { type: "null" }] },
              error: {
                type: ["object", "null"],
                required: ["code", "message"],
                properties: { code: { enum: ["bad_request", "not_found", "ambiguous"] }, message: { type: "string" }, registries: { type: "array", items: { type: "string" } } },
              },
            },
          },
        },
      },
    },
  },
};

const usageResponse = {
  type: "object",
  required: ["api_version", "as_of", "license", "data"],
  additionalProperties: false,
  properties: {
    api_version: { const: "v1" },
    as_of: dateTime,
    license: { $ref: "#/components/schemas/License" },
    data: {
      type: "object",
      required: ["key", "limits", "today", "days"],
      additionalProperties: false,
      properties: {
        key: { type: "object", required: ["prefix", "tier"], additionalProperties: false, properties: { prefix: { type: "string", description: "The first characters of the key." }, tier: { enum: ["free", "builder", "pro"] } } },
        limits: { type: "object", required: ["per_minute", "per_day"], additionalProperties: false, properties: { per_minute: { type: "integer" }, per_day: { type: "integer" } } },
        today: {
          type: "object",
          required: ["date", "used", "remaining", "limit", "resets_at"],
          additionalProperties: false,
          properties: { date: { type: "string" }, used: { type: "integer" }, remaining: { type: "integer" }, limit: { type: "integer" }, resets_at: dateTime },
        },
        days: {
          type: "array",
          description: "The last 30 UTC days, newest first, with the requests made on each and by endpoint.",
          items: {
            type: "object",
            required: ["date", "total", "by_endpoint"],
            additionalProperties: false,
            properties: { date: { type: "string" }, total: { type: "integer" }, by_endpoint: { type: "object", additionalProperties: { type: "integer" } } },
          },
        },
      },
    },
  },
};

const checkFlags = {
  type: "object",
  description: "Five dated facts. None is a verdict and none is weighed into a score.",
  required: ["first_seen", "ownership_changes", "revoked_feedback", "fleet", "registration_file"],
  additionalProperties: false,
  properties: {
    first_seen: {
      type: "object",
      description: "When Nooscape first saw the listing. Not when the agent was registered.",
      required: ["present", "first_seen_at", "days_since_first_seen", "threshold_days", "basis"],
      additionalProperties: false,
      properties: { ...flagBase, first_seen_at: nullableDateTime, days_since_first_seen: nullable("integer"), threshold_days: { type: "integer", description: "present is true when the listing was first seen within this many days." } },
    },
    ownership_changes: {
      type: "object",
      description: "Changes of hands recorded in Nooscape's ledger of the registry's transfers. EVM registries are located by block (the ledger holds blocks, not clocks); Solana by the date Nooscape recorded the transfer.",
      required: ["present", "changes_recorded", "handouts_recorded", "latest_change_block", "ledger_through_block", "blocks_since_latest_change", "block_days_since_latest_change", "latest_change_recorded_at", "basis"],
      additionalProperties: false,
      properties: {
        ...flagBase,
        changes_recorded: nullable("integer", { description: "Transfers recorded, apart from the platform hand-outs made just after a mint." }),
        handouts_recorded: nullable("integer", { description: "Platform hand-outs just after a mint, which are not counted as changes. EVM registries only." }),
        latest_change_block: nullable("integer"),
        ledger_through_block: nullable("integer", { description: "The block the identity ledger is read through." }),
        blocks_since_latest_change: nullable("integer"),
        block_days_since_latest_change: nullable("number", { description: "Robinhood Chain only: blocks divided by 864,000. A proxy, not a date." }),
        latest_change_recorded_at: nullableDateTime,
      },
    },
    revoked_feedback: {
      type: "object",
      description: "Ratings recorded against the agent and how many were later revoked by the rater. Read on Robinhood Chain only.",
      required: ["present", "rating_count", "revoked_count", "revoked_share", "measured_through_block", "basis"],
      additionalProperties: false,
      properties: { ...flagBase, rating_count: nullable("integer"), revoked_count: nullable("integer"), revoked_share: nullable("number", { description: "revoked_count divided by rating_count, to three places. null with no ratings." }), measured_through_block: nullable("integer") },
    },
    fleet: {
      type: "object",
      description: "A fleet means identities registered by one wallet, and nothing more.",
      required: ["present", "listed_by_same_wallet", "same_host_others", "same_name_others", "basis"],
      additionalProperties: false,
      properties: {
        ...flagBase,
        listed_by_same_wallet: nullable("integer", { description: "What this wallet registered, this agent included: the listings Nooscape shows or, on a chain whose whole registry Nooscape reads, every registration it holds, listed or not. The basis says which." }),
        same_host_others: nullable("integer", { description: "The other listings that share this agent's host, whoever registered them (on a chain whose whole registry Nooscape reads, the other registrations, listed or not). It does not show common ownership." }),
        same_name_others: nullable("integer", { description: "The other listings that share this agent's name, whoever registered them. It does not show common ownership." }),
      },
    },
    registration_file: registrationFile,
  },
};

const checkResult = {
  type: "object",
  required: ["agent", "evidence", "flags", "sources"],
  additionalProperties: false,
  properties: {
    agent: {
      type: "object",
      required: ["chain", "agent_id", "registry", "nooscape_id", "name", "registrant", "locator_host", "page_url"],
      additionalProperties: false,
      properties: {
        chain: { enum: CHAINS },
        agent_id: { type: "string" },
        registry: { type: "string" },
        nooscape_id: { type: "string" },
        name: { type: "string" },
        registrant: nullable("string"),
        locator_host: nullable("string"),
        page_url: { type: "string" },
      },
    },
    evidence,
    flags: checkFlags,
    sources: {
      type: "object",
      description: "Where each fact was read, and how far each ledger is read through.",
      required: ["registry", "registry_last_pass_at", "activity_through_block", "ratings_measured_through_block", "registration_read_at"],
      additionalProperties: false,
      properties: {
        registry: { $ref: "#/components/schemas/AgentSource" },
        registry_last_pass_at: { ...nullableDateTime, description: "When Nooscape last finished reading this chain's registry, or null when that could not be read." },
        activity_through_block: nullable("integer", { description: "EVM registries: the block the identity ledger is read through." }),
        ratings_measured_through_block: nullable("integer"),
        registration_read_at: nullableDateTime,
      },
    },
    pay_to: {
      type: "object",
      description:
        "Only when the request carried pay_to: that address set against the wallet the agent's registry returned for getAgentWallet when the check ran. A read that was not made is not_read, and is never taken for a registry that holds none.",
      required: ["address", "burn_address", "outcome", "agent_wallet", "read_at", "reason", "basis"],
      additionalProperties: false,
      properties: {
        address: { type: "string", description: "The address that was asked about, in lower case." },
        burn_address: {
          type: "boolean",
          description:
            "true when the address is the zero address or 0x000000000000000000000000000000000000dead, which tokens are sent to in order to destroy them: no one is known to hold a key for either, so a payment made to one reaches no one. Given whatever the registry holds, and when it was not read.",
        },
        outcome: {
          enum: ["matches_agent_wallet", "differs_from_agent_wallet", "no_agent_wallet", "not_read"],
          description:
            "matches_agent_wallet: the registry holds a wallet and it is this address. differs_from_agent_wallet: it holds a wallet and it is another address. no_agent_wallet: it holds none (none was set, or it was cleared when the agent changed hands). not_read: the registry could not be read, so nothing is said either way.",
        },
        agent_wallet: nullable("string", { description: "The wallet the registry holds for the agent, in lower case. null when it holds none, and when it was not read." }),
        read_at: nullableDateTime,
        reason: nullable("string", { description: "Why the registry was not read. null when it was." }),
        basis: { type: "string", description: "What was compared, and what a match does not show." },
      },
    },
  },
};

const checkRequest = {
  type: "object",
  description: "Give exactly one of agent, wallet or url. chain narrows a wallet or a url. pay_to goes with an agent.",
  additionalProperties: false,
  properties: {
    agent: {
      type: "object",
      required: ["chain", "id"],
      additionalProperties: false,
      properties: { chain: { enum: CHAINS }, id: { type: "string" }, registry: { enum: ["solana_8004", "solana_said", "solana_registry", "solana_agenc"] } },
    },
    wallet: { type: "string", description: "A wallet address. The check answers for the listings it registered." },
    url: { type: "string", description: "An endpoint address. Only its host is used, to find listings that registered that host. Nothing is fetched." },
    chain: { enum: CHAINS },
    pay_to: { type: "string", description: "Only with agent, and not for Solana: an address, such as the payTo of a payment requirement. It is set against the wallet the agent's registry holds, which is read from the agent's chain when the request is made." },
  },
};

const checkResponse = {
  type: "object",
  required: ["api_version", "as_of", "source", "license", "data", "signed_payload", "signature"],
  additionalProperties: false,
  properties: {
    api_version: { const: "v1" },
    as_of: { ...dateTime, description: "When the check ran." },
    source: { type: "object", required: ["kind", "subject"], additionalProperties: false, properties: { kind: { const: "check" }, subject: { enum: ["agent", "wallet", "url"] } } },
    license: { $ref: "#/components/schemas/License" },
    data: {
      type: "object",
      required: ["subject", "statement", "matched_total", "matched_total_capped", "results"],
      additionalProperties: false,
      properties: {
        subject: {
          type: "object",
          required: ["type", "value", "host"],
          additionalProperties: false,
          properties: { type: { enum: ["agent", "wallet", "url"] }, value: { type: "string" }, host: nullable("string", { description: "For a url, the host that was matched." }) },
        },
        statement: { type: "string", description: "What the facts are and are not: none is a verdict." },
        matched_total: { type: "integer", description: "How many listings were checked. A wallet or url answers for at most 10, newest first." },
        matched_total_capped: { type: "boolean", description: "True when the search page was full, so there may be more listings than were checked." },
        results: { type: "array", items: { $ref: "#/components/schemas/CheckResult" } },
      },
    },
    signed_payload: { type: "string", description: "The exact text that was signed. Parsed, it is this answer without signed_payload and signature." },
    signature: {
      type: "object",
      description: "Signs what Nooscape answered and when. It does not vouch for the agent.",
      required: ["algorithm", "value", "payload_sha256", "key_id", "public_key_pem", "key_list"],
      additionalProperties: false,
      properties: {
        algorithm: { const: "Ed25519" },
        value: { type: "string", description: "Base64 Ed25519 signature over the UTF-8 bytes of signed_payload." },
        payload_sha256: { type: "string", description: "SHA-256 of signed_payload, in hex." },
        key_id: { type: "string" },
        public_key_pem: { type: "string" },
        key_list: { type: "string", format: "uri", description: "Where the site publishes its keys, to check key_id and the key against." },
      },
    },
  },
};

const errorResponse = {
  type: "object",
  required: ["error"],
  additionalProperties: false,
  properties: {
    error: {
      type: "object",
      required: ["code", "message"],
      properties: {
        code: { enum: ["bad_request", "invalid_key", "key_required", "tier_required", "not_found", "ambiguous", "method_not_allowed", "rate_limited", "quota_exceeded", "unavailable"] },
        message: { type: "string" },
        registries: { type: "array", items: { type: "string" }, description: "On ambiguous: the registries that list the address." },
        payment_id: { type: "string", description: "On unavailable, for a payment that has not settled: the id to quote to the operator. Send the same request with the same payment again." },
      },
    },
  },
};

/** What a 402 carries (x402 version 2): the price, and how to pay it. The same document is in the PAYMENT-REQUIRED header, base64 encoded. */
const paymentRequired = {
  type: "object",
  description: "The price of this call and how to pay it, in the x402 format (https://x402.org). Sign the transfer in accepts[0], send it base64 encoded in a PAYMENT-SIGNATURE header, and send the request again.",
  required: ["x402Version", "error", "resource", "accepts", "extensions"],
  additionalProperties: false,
  properties: {
    x402Version: { const: 2 },
    error: { type: "string", description: "Why a payment is asked for, or why the one sent was not taken." },
    resource: {
      type: "object",
      required: ["url", "description", "mimeType"],
      additionalProperties: false,
      properties: { url: { type: "string" }, description: { type: "string" }, mimeType: { type: "string" } },
    },
    accepts: {
      type: "array",
      minItems: 1,
      maxItems: 2,
      description: "One set of terms for each network that takes payment, Base first where it is offered and then Arc. Pay on any one of them.",
      items: {
        type: "object",
        required: ["scheme", "network", "amount", "asset", "payTo", "maxTimeoutSeconds", "extra"],
        additionalProperties: false,
        properties: {
          scheme: { const: "exact" },
          network: { type: "string", description: "CAIP-2 chain id: eip155:8453 is Base and eip155:5042 is Arc mainnet." },
          amount: { type: "string", description: "USDC base units (six decimals): 5000 is $0.005." },
          asset: { type: "string", description: "The USDC contract on that network." },
          payTo: { type: "string", description: "The receiving address. The transfer goes from the caller's wallet to it and Nooscape never holds a caller's funds." },
          maxTimeoutSeconds: { type: "integer" },
          extra: { type: "object", description: "The token's EIP-712 name and version, and the transfer method (eip3009)." },
        },
      },
    },
    extensions: { type: "object", description: "x402 extensions. bazaar says how to call this route: its method, the body or the path parameters, and a JSON Schema they validate against (https://docs.cdp.coinbase.com/x402/seller/get-discovered). It is only a description and changes no price or term." },
  },
};

const envelope = (data: Record<string, unknown>) => ({
  type: "object",
  required: ["api_version", "as_of", "license", "data"],
  additionalProperties: false,
  properties: { api_version: { const: "v1" }, as_of: dateTime, license: { $ref: "#/components/schemas/License" }, data },
});

const watchRow = {
  type: "object",
  required: ["nooscape_id", "chain", "agent_id", "registry", "listed", "watching_since", "page_url"],
  additionalProperties: false,
  properties: {
    nooscape_id: { type: "string", description: "The listing's id on Nooscape. It is what DELETE /api/v1/watches/{nooscape_id} takes." },
    chain: { type: ["string", "null"], enum: WATCH_CHAINS_OR_NULL },
    agent_id: { type: ["string", "null"], description: "The registry token id, or the Solana address." },
    registry: { type: ["string", "null"] },
    listed: { type: "boolean", description: "Whether the listing is in the public view now. A listing that leaves it stays on the list, and an event says so." },
    watching_since: dateTime,
    page_url: { type: "string" },
  },
};

const watchList = envelope({
  type: "object",
  required: ["limit", "watching", "watches"],
  additionalProperties: false,
  properties: { limit: { type: "integer" }, watching: { type: "integer" }, watches: { type: "array", items: watchRow } },
});

const watchAddRequest = {
  type: "object",
  required: ["agents"],
  additionalProperties: false,
  properties: {
    agents: {
      type: "array",
      minItems: 1,
      maxItems: 25,
      items: {
        type: "object",
        required: ["chain", "id"],
        additionalProperties: false,
        properties: { chain: { enum: WATCH_CHAINS }, id: { type: "string" }, registry: { enum: ["solana_8004", "solana_said", "solana_registry", "solana_agenc"], description: "Solana only, when more than one registry lists the address." } },
      },
    },
  },
};

const watchAddResponse = envelope({
  type: "object",
  required: ["limit", "watching", "results"],
  additionalProperties: false,
  properties: {
    limit: { type: "integer" },
    watching: { type: "integer", description: "How many listings the key watches now." },
    results: {
      type: "array",
      description: "One result for each agent asked for, in the order asked.",
      items: {
        type: "object",
        required: ["chain", "id", "status", "nooscape_id", "message"],
        additionalProperties: false,
        properties: {
          chain: { type: "string" },
          id: { type: "string" },
          status: { enum: ["added", "already_watching", "not_found", "ambiguous", "bad_request", "limit_reached"] },
          nooscape_id: { type: ["string", "null"] },
          message: { type: ["string", "null"] },
        },
      },
    },
  },
});

const watchRemoveResponse = envelope({ type: "object", required: ["removed", "nooscape_id"], additionalProperties: false, properties: { removed: { const: true }, nooscape_id: { type: "string" } } });

const EVENT_NAMES = ["ownership.changed", "feedback.added", "feedback.revoked", "claim.changed", "listing.removed", "listing.restored"];

const webhookRequest = {
  type: "object",
  required: ["url"],
  additionalProperties: false,
  properties: {
    url: { type: "string", maxLength: 500, description: "An https address on a public name, with no user name, no password and no port. It is checked again before every delivery." },
    rotate_secret: {
      type: "boolean",
      description:
        "Optional. True gives the webhook a new signing secret in the same call, and the old one stops working at once. Leave it out when a receiver only moved: a new address keeps the secret. Send it when the old receiver may still hold the secret. The test event is signed with the new secret, so a receiver that still holds the old one will refuse it: set the new secret there and send the same address again.",
    },
  },
};

const webhookResponse = envelope({
  type: "object",
  description: "The key's webhook. With none, configured is false and only the event names follow.",
  required: ["configured", "events"],
  additionalProperties: false,
  properties: {
    configured: { type: "boolean" },
    url: { type: "string" },
    status: { enum: ["active", "off"], description: "off after 20 failed tries in a row. Setting the address again turns it on." },
    off_since: nullableDateTime,
    consecutive_failures: { type: "integer" },
    turned_off_after_failures: { type: "integer" },
    secret_version: { type: "integer" },
    signing_secret: { type: "string", description: "What a delivery's signature is made with: HMAC-SHA256 of the timestamp, a dot and the body. Shown to the key and to nobody else. Rotating it gives a new one." },
    events: { type: "array", items: { enum: [...EVENT_NAMES, "ping"] }, description: "The events a webhook may be sent." },
    created_at: nullableDateTime,
    updated_at: nullableDateTime,
    ping: {
      type: "object",
      description: "Only in the answer to PUT: what the address answered to a test sent when it was set. The address is saved whatever it answered.",
      required: ["ok"],
      additionalProperties: false,
      properties: { ok: { type: "boolean" }, status: { type: ["integer", "null"] }, error: { type: "string" } },
    },
  },
});

const webhookRemoveResponse = envelope({ type: "object", required: ["removed", "configured"], additionalProperties: false, properties: { removed: { type: "boolean" }, configured: { const: false } } });

const webhookDeliveries = envelope({
  type: "object",
  required: ["deliveries"],
  additionalProperties: false,
  properties: {
    deliveries: {
      type: "array",
      description: "The last 20 events written for the key, newest first.",
      items: {
        type: "object",
        required: ["id", "type", "nooscape_id", "status", "attempts", "last_status", "last_error", "next_attempt_at", "created_at", "sent_at"],
        additionalProperties: false,
        properties: {
          id: { type: "string" },
          type: { enum: EVENT_NAMES },
          nooscape_id: { type: "string" },
          status: { enum: ["pending", "sent", "dead"], description: "dead is given up after six tries." },
          attempts: { type: "integer" },
          last_status: { type: ["integer", "null"], description: "The HTTP status the address answered with on the last try." },
          last_error: { type: ["string", "null"], description: "A short word for why the last try failed, when it did." },
          next_attempt_at: nullableDateTime,
          created_at: dateTime,
          sent_at: nullableDateTime,
        },
      },
    },
  },
});
const hashText = { type: "string" } as const;
const validationStatus = { enum: ["valid", "invalid", "partial"] } as const;

/** The signed evidence packet the verify endpoint takes: the file the site's download button saves. */
const evidencePacket = {
  type: "object",
  description:
    "A signed evidence packet as the site's Export signed JSON button saves it. A field the packet does not define is ignored, and the rest is rebuilt in the order the relay signed it before the signed payload is rebuilt from it.",
  required: ["format", "exportedAt", "verification", "envelope"],
  properties: {
    format: { const: "Nooscape Signed Evidence Envelope v1" },
    exportedAt: { type: "string" },
    verification: {
      type: "object",
      required: ["signatureAlgorithm", "signedField", "publicKeyPem", "instructions"],
      properties: { signatureAlgorithm: { type: "string" }, signedField: { type: "string" }, publicKeyPem: { type: "string" }, instructions: { type: "string" } },
    },
    envelope: {
      type: "object",
      required: ["agentId", "observedAt", "sequence", "algorithm", "integrityHash", "signatureAlgorithm", "signature", "relayPublicKeyPem", "canonicalPayload", "relayMode", "entries"],
      properties: {
        agentId: { type: "string" },
        observedAt: { type: "string" },
        sequence: { type: "number" },
        algorithm: { type: "string" },
        integrityHash: hashText,
        signatureAlgorithm: { type: "string" },
        signature: { type: "string", description: "Base64." },
        relayPublicKeyPem: { type: "string" },
        relayKeyId: { type: "string", description: "The id the key has in /.well-known/nooscape-keys.json. A packet without one cannot be matched to a published key." },
        canonicalPayload: { type: "string", description: "The string the signature covers." },
        relayMode: { type: "string" },
        publisherValidation: {
          type: "object",
          required: ["status", "publisherName", "publicKeyFingerprint", "verifiedAt", "statusChangedAt"],
          properties: {
            status: { enum: ["allowlisted", "expired", "revoked", "unverified"] },
            publisherName: nullable("string"),
            publicKeyFingerprint: nullable("string"),
            verifiedAt: nullable("string"),
            statusChangedAt: nullable("string"),
          },
        },
        entries: {
          type: "array",
          items: {
            type: "object",
            required: ["id", "observedAt", "event", "detail", "source", "proofReference"],
            properties: {
              id: { type: "string" },
              observedAt: { type: "string" },
              event: { type: "string" },
              detail: { type: "string" },
              source: { type: "string" },
              proofReference: { type: "string" },
              provenance: {
                type: "object",
                required: ["observationId", "contentHash", "canonicalLocator", "validationStatus"],
                properties: { observationId: { type: "string" }, contentHash: hashText, canonicalLocator: { type: "string" }, validationStatus },
              },
            },
          },
        },
        provenance: {
          type: "object",
          required: ["evidenceClass", "sourceLabel", "sourceRoot", "canonicalLocator", "contentHash", "rawPayloadAccess", "retentionPolicy", "validationStatus"],
          properties: {
            evidenceClass: { const: "persisted-observation" },
            sourceLabel: { type: "string" },
            sourceRoot: { type: "string" },
            canonicalLocator: { type: "string" },
            contentHash: hashText,
            rawPayloadAccess: { const: "private-object-store" },
            retentionPolicy: { type: "string" },
            validationStatus,
          },
        },
      },
    },
  },
} as const;

const verifyResponse = {
  type: "object",
  required: ["api_version", "as_of", "source", "license", "data"],
  additionalProperties: false,
  properties: {
    api_version: { const: "v1" },
    as_of: { ...dateTime, description: "When the check ran." },
    source: {
      type: "object",
      required: ["kind", "key_list"],
      additionalProperties: false,
      properties: { kind: { const: "evidence_packet" }, key_list: { type: "string", description: "Where the keys the check used are published." } },
    },
    license: { $ref: "#/components/schemas/License" },
    data: {
      type: "object",
      required: [
        "valid",
        "verified_by_nooscape",
        "hash_valid",
        "signature_valid",
        "key_matches_envelope",
        "payload_matches_envelope_fields",
        "issued_by_current_relay",
        "key_status",
        "agent_id",
        "observed_at",
        "sequence",
        "entry_count",
        "signature_algorithm",
        "publisher_key_allowlisted",
        "publisher_name",
        "issues",
        "statement",
      ],
      additionalProperties: false,
      properties: {
        valid: { type: "boolean", description: "True when every check holds and issues is empty." },
        verified_by_nooscape: {
          type: "boolean",
          description: "True when the digest, the signature, the key and the displayed fields all hold: the packet is unchanged since a key Nooscape publishes signed it. It can be true while valid is false, when only a label in the export wrapper is wrong.",
        },
        hash_valid: { type: "boolean", description: "The SHA-256 digest matches the canonical payload." },
        signature_valid: { type: "boolean", description: "The Ed25519 signature holds for the canonical payload, under the key in the packet." },
        key_matches_envelope: { type: "boolean", description: "The key in the export wrapper is the key in the envelope." },
        payload_matches_envelope_fields: { type: "boolean", description: "The signed payload is exactly the one rebuilt from the displayed fields, so a displayed field cannot be changed under an untouched signature." },
        issued_by_current_relay: { type: "boolean", description: "The key is the one that signs today." },
        key_status: { enum: ["active", "retired", "revoked", "unknown"], description: "Where the packet's key stands in the published key list. unknown: the list does not have it, or the packet names no key." },
        agent_id: { type: "string" },
        observed_at: { type: "string", description: "As the packet states it. The signed payload carries the same date." },
        sequence: { type: "number", description: "Echoed from beside the signed bytes: a label and not a checkpoint." },
        entry_count: { type: "integer", description: "The number of entries in the signed payload." },
        signature_algorithm: { type: "string" },
        publisher_key_allowlisted: { type: "boolean", description: "The relay stated, when it issued the packet, that the publisher's key was allowlisted, and the whole proof chain holds with the key that signs today." },
        publisher_name: nullable("string", { description: "The publisher the relay named, when publisher_key_allowlisted is true." }),
        issues: { type: "array", items: { type: "string" }, description: "Each reason the packet is not valid, in words." },
        statement: { type: "string", description: "What the check shows and does not show: nothing about the agent the packet is about." },
      },
    },
  },
} as const;

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (name: string, description: string) => ({ description, content: { "application/json": { schema: ref(name) } } });
const errors = (...statuses: number[]) =>
  Object.fromEntries(
    statuses.map(status => [
      String(status),
      {
        ...json("Error", { 400: "The request is not valid.", 401: "The key is missing or not valid. A wrong key is refused, not treated as no key.", 403: "The key is valid but its tier does not open this endpoint. The body names the tier that does.", 404: "Nothing listed matches. A hidden, withdrawn or closed record is never served, and looks the same as one that does not exist.", 405: "That method is not one this path takes. The Allow header names the ones it does.", 409: "More than one registry lists that address.", 413: "The body is larger than this endpoint takes.", 429: "Over the limit for the minute (rate_limited) or for the day (quota_exceeded). Wait Retry-After seconds.", 503: "The data cannot be read now. Wait Retry-After seconds." }[status] ?? "Error"),
        ...(status === 429 || status === 503 ? { headers: { "Retry-After": { description: "Seconds to wait.", schema: { type: "string" } } } } : {}),
      },
    ])
  );

const rateHeaders = {
  "X-RateLimit-Limit": { description: "Requests allowed per minute from one address.", schema: { type: "string" } },
  "X-RateLimit-Remaining": { description: "Requests left in the current minute.", schema: { type: "string" } },
};

const keyedHeaders = {
  ...rateHeaders,
  "X-Api-Tier": { description: "The key's tier. Sent only with a key.", schema: { type: "string" } },
  "X-Quota-Limit": { description: "Requests the key may make today (UTC). Sent only with a key.", schema: { type: "string" } },
  "X-Quota-Remaining": { description: "Requests the key has left today. Sent only with a key.", schema: { type: "string" } },
  "X-Quota-Reset": { description: "When the day's count restarts. Sent only with a key.", schema: { type: "string" } },
};

/** What a caller with no key may send to pay for a call, and what comes back with the answer. */
const payParameter = { name: "PAYMENT-SIGNATURE", in: "header", description: "A payment for this call (x402, base64 JSON), in answer to a 402. Ignored when the request carries a key, and on a lookup that is within the free limit.", schema: { type: "string" } };
const payResponseHeaders = {
  "PAYMENT-RESPONSE": { description: "Sent when this answer was paid for: base64 JSON with the settlement transaction, the network and the payer.", schema: { type: "string" } },
};
const paymentRequiredResponse = (description: string) => ({
  ...json("PaymentRequired", description),
  headers: { "PAYMENT-REQUIRED": { description: "The same document as the body, base64 encoded.", schema: { type: "string" } } },
});

/** An endpoint the public tier may call, and a key may call with a higher allowance. */
/** The daily export's manifest, as server/exportAgents.ts writes it. The signature covers signed_payload, the exact text of payload. */
const exportManifest = {
  type: "object",
  required: ["format", "payload", "signed_payload", "signature"],
  properties: {
    format: { const: "nooscape-export-v1" },
    payload: {
      type: "object",
      required: ["format", "dataset", "date", "generated_at", "file", "rows", "rows_by_chain", "chains_last_pass", "fields", "statement", "license"],
      properties: {
        format: { const: "nooscape-export-v1" },
        dataset: { const: "agents" },
        date: { type: "string", format: "date", description: "The UTC day the export is for." },
        generated_at: { type: "string", format: "date-time" },
        file: {
          type: "object",
          required: ["name", "bytes", "sha256"],
          properties: { name: { type: "string", description: "agents-YYYY-MM-DD.jsonl.gz" }, bytes: { type: "integer" }, sha256: { type: "string", description: "SHA-256 of the gzip file as served, in hex." } },
        },
        rows: { type: "integer" },
        rows_by_chain: { type: "object", additionalProperties: { type: "integer" } },
        chains_last_pass: { type: "object", additionalProperties: { type: ["string", "null"], format: "date-time" }, description: "When each chain's sources last finished a pass, or null." },
        fields: { type: "array", items: { type: "string" }, description: "The fields of each line, in order: chain, agent_id, registry, nooscape_id, page_url, name, registrant, locator_host, first_seen_at, last_seen_at, listed_because, evidence_level, feedback_count." },
        statement: { type: "string" },
        license: { type: "object" },
      },
    },
    signed_payload: { type: "string", description: "The exact text that was signed. Parsed, it is payload." },
    signature: {
      type: "object",
      required: ["algorithm", "value", "payload_sha256", "key_id", "public_key_pem", "key_list"],
      properties: {
        algorithm: { const: "Ed25519" },
        value: { type: "string", description: "Base64 Ed25519 signature over the UTF-8 bytes of signed_payload." },
        payload_sha256: { type: "string" },
        key_id: { type: "string" },
        public_key_pem: { type: "string" },
        key_list: { type: "string", format: "uri", description: "Where the site publishes its keys, to check key_id against." },
      },
    },
  },
};

const exportDateParameter = { name: "date", in: "path", required: true, description: "The UTC day, as YYYY-MM-DD.", schema: { type: "string", format: "date" } };
const exportManifestResponse = (description: string) => ({ "200": { ...json("ExportManifest", description), headers: keyedHeaders } });

const optionalKey = [{}, { bearerAuth: [] }];
const needsKey = [{ bearerAuth: [] }];

export const API_V1_SPEC = {
  openapi: "3.1.0",
  info: {
    title: "Nooscape API",
    version: "1.0.0",
    summary: "Read-only facts about agents listed in public registries, each with the date it was read.",
    description:
      "Nooscape is an observatory. It reads public agent registries and says what it saw and when. This API changes no record: payment never changes a record, a tier or an evidence level, and nothing here says an agent is safe or unsafe. Agents listed here are acknowledged, not reviewed, and have no tier. Text an owner wrote is shown only as the owner's word. The public tier needs no key and allows 30 requests a minute from one address. A free key raises that to 60 a minute, up to 50,000 a day, and unlocks a batch lookup, an agent's history and the key's own usage. The pre-flight check needs a Pro key. A Builder or Pro key may watch up to 100 listings and have one https address called when something is recorded about one of them (an ownership change, a rating added or taken back, a claim edit, a listing leaving or returning to the public view): the one thing a key can write is its own watchlist and webhook. An event states a recorded fact with its date, in the words this API already uses. It is signed, is sent at least once, and may arrive out of order. Where pay per call is switched on, a caller with no key may instead pay in USDC on Arc, or on Base where it is offered (x402, v2), for a lookup past the free limit and for the check: the transfer goes from the caller's wallet to Nooscape's receiving address, and Nooscape never holds a caller's funds.",
    license: { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
    contact: { name: "Nooscape", url: "https://nooscape.si/contact" },
  },
  servers: [{ url: "https://nooscape.si" }],
  security: optionalKey,
  paths: {
    "/api/v1/usage": {
      get: { operationId: "getUsage", summary: "What this key has used.", description: "Needs a key. Today's count against the day's allowance, and the last 30 days by endpoint.", security: needsKey, responses: { "200": { ...json("UsageResponse", "The key's usage."), headers: keyedHeaders }, ...errors(401, 429, 503) } },
    },
    "/api/v1/agents/batch": {
      post: {
        operationId: "batchAgents",
        summary: "Up to 25 agents in one request.",
        description: "Needs a key. The body names the agents; each gets its own result and status, so one that is not listed does not spoil the rest. The request counts once against the key's limits.",
        security: needsKey,
        requestBody: { required: true, content: { "application/json": { schema: ref("BatchRequest") } } },
        responses: { "200": { ...json("BatchResponse", "One result for each agent asked for."), headers: keyedHeaders }, ...errors(400, 401, 429, 503) },
      },
    },
    "/api/v1/check": {
      post: {
        operationId: "check",
        summary: "Pre-flight facts for an agent, a wallet or an endpoint URL.",
        description:
          "Needs a Pro key, or a payment for the call (x402): with no key the answer is 402 with the price, and a request that carries a payment is answered like one that carries a Pro key. A payment is charged only for an answer that was built and delivered. Give exactly one of agent, wallet or url. For each listing: the evidence level, five dated flags (first seen, ownership changes, revoked feedback share, fleet size, registration file) and the sources they were read from. Facts only: there is no score and no verdict, and a flag that is present is a fact to weigh and not a finding. A wallet or a url answers for the listings it matches exactly, newest first, up to 10. Nothing is fetched from the endpoint. An agent may also carry pay_to, an address that is set against the wallet the agent's registry holds: the result then has a pay_to block that says whether they match, differ or the registry holds none, and that is one read of the agent's chain made when the request is made. The request counts once against the key's limits. The answer is signed with Ed25519 by a key listed at /.well-known/nooscape-keys.json: signed_payload is the exact text signed, so the answer can be kept and checked later. The signature says what Nooscape answered and when, and nothing more about the agent.",
        security: [{ bearerAuth: [] }, {}],
        parameters: [payParameter],
        requestBody: { required: true, content: { "application/json": { schema: ref("CheckRequest") } } },
        responses: {
          "200": { ...json("CheckResponse", "The facts for each listing matched."), headers: { ...keyedHeaders, ...payResponseHeaders } },
          "402": paymentRequiredResponse("No key and no payment, or a payment that was not taken. The body is the price and how to pay it; nothing was charged."),
          ...errors(400, 401, 403, 404, 409, 429, 503),
        },
      },
    },
    "/api/v1/verify": {
      post: {
        operationId: "verifyEvidence",
        summary: "Check a signed evidence packet.",
        description:
          "Free, and needs no key. The body is a packet as the site's Export signed JSON button saves it. The answer says whether the SHA-256 digest and the Ed25519 signature hold, whether the displayed fields are the signed ones, and which key signed it and where that key stands in /.well-known/nooscape-keys.json. It says nothing about the agent the packet is about. The same check runs offline in the nooscape-verify package, which reads that key list from a file you keep.",
        requestBody: { required: true, content: { "application/json": { schema: ref("EvidencePacket") } } },
        responses: { "200": { ...json("VerifyResponse", "The result of the check."), headers: keyedHeaders }, ...errors(400, 401, 413, 429, 503) },
      },
    },
    "/api/v1/exports/agents/latest": {
      get: {
        operationId: "getLatestAgentsExport",
        summary: "The newest daily export's manifest.",
        description:
          "Free, and needs no key. Once a day Nooscape writes every agent it lists on a chain this API serves to one gzip file of JSON lines, with the fields the agent's own answer gives (no activity or rating timeline, only the count of ratings), under CC BY 4.0. This answers that day's manifest: the file's name, size and SHA-256, the row counts, when each chain was last read, and an Ed25519 signature over the exact text of the payload, by a key listed at /.well-known/nooscape-keys.json. Fetch the file from /api/v1/exports/agents/{date}/data with the manifest's date.",
        responses: { ...exportManifestResponse("The newest manifest."), ...errors(401, 404, 429, 503) },
      },
    },
    "/api/v1/exports/agents/{date}": {
      get: {
        operationId: "getAgentsExport",
        summary: "One day's export manifest.",
        description: "Free, and needs no key. The manifest of the export for that UTC day. Exports are kept for 30 days.",
        parameters: [exportDateParameter],
        responses: { ...exportManifestResponse("That day's manifest."), ...errors(400, 401, 404, 429, 503) },
      },
    },
    "/api/v1/exports/agents/{date}/data": {
      get: {
        operationId: "getAgentsExportData",
        summary: "One day's export file.",
        description: "Free, and needs no key. The gzip file the day's manifest names: one JSON object a line, its fields in the order the manifest lists them. Check its SHA-256 against the manifest.",
        parameters: [exportDateParameter],
        responses: {
          "200": { description: "The gzip file of JSON lines.", headers: keyedHeaders, content: { "application/gzip": { schema: { type: "string", format: "binary" } } } },
          ...errors(400, 401, 404, 429, 503),
        },
      },
    },
    "/api/v1/watches": {
      get: {
        operationId: "listWatches",
        summary: "The listings this key watches.",
        description: "Needs a Builder or Pro key.",
        security: needsKey,
        responses: { "200": { ...json("WatchList", "The watchlist."), headers: keyedHeaders }, ...errors(401, 403, 429, 503) },
      },
      post: {
        operationId: "addWatches",
        summary: "Watch up to 25 more listings, up to 100 in all.",
        description: "Needs a Builder or Pro key. Each agent gets its own result, so one that is not listed does not spoil the rest. Only what is recorded after a listing is added is sent: nothing is sent for what happened before.",
        security: needsKey,
        requestBody: { required: true, content: { "application/json": { schema: ref("WatchAddRequest") } } },
        responses: { "200": { ...json("WatchAddResponse", "One result for each agent asked for."), headers: keyedHeaders }, ...errors(400, 401, 403, 429, 503) },
      },
    },
    "/api/v1/watches/{nooscape_id}": {
      delete: {
        operationId: "removeWatch",
        summary: "Stop watching a listing.",
        description: "Needs a Builder or Pro key. The id is the nooscape_id the watchlist shows, so a listing that has left the public view can still be removed.",
        security: needsKey,
        parameters: [{ name: "nooscape_id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { ...json("WatchRemoveResponse", "The listing is no longer watched."), headers: keyedHeaders }, ...errors(400, 401, 403, 404, 429, 503) },
      },
    },
    "/api/v1/webhook": {
      get: {
        operationId: "getWebhook",
        summary: "This key's webhook and its signing secret.",
        description: "Needs a Builder or Pro key.",
        security: needsKey,
        responses: { "200": { ...json("WebhookResponse", "The webhook, or that there is none."), headers: keyedHeaders }, ...errors(401, 403, 429, 503) },
      },
      put: {
        operationId: "setWebhook",
        summary: "Set the https address that events are sent to.",
        description:
          "Needs a Builder or Pro key. The address is checked, saved, and sent a test event (type ping) so its owner sees at once whether it is right; it is saved whatever the test got. Setting it again turns a webhook that was turned off back on. A new address keeps the signing secret unless rotate_secret is true. A delivery is a POST of a JSON body with X-Nooscape-Event, X-Nooscape-Delivery, X-Nooscape-Timestamp and X-Nooscape-Signature (t=<seconds>,v1=<hex HMAC-SHA256 of the timestamp, a dot and the body, under the signing secret>). Any 2xx answer is a success. A failed try is tried again after 1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours, and then given up. A redirect is a failure. Changes are limited to 6 a minute.",
        security: needsKey,
        requestBody: { required: true, content: { "application/json": { schema: ref("WebhookRequest") } } },
        responses: { "200": { ...json("WebhookResponse", "The webhook as saved, and what the test got."), headers: keyedHeaders }, ...errors(400, 401, 403, 429, 503) },
      },
      delete: {
        operationId: "removeWebhook",
        summary: "Remove the webhook.",
        description: "Needs a Builder or Pro key. The watchlist stays. The address is erased, and the secret's version number is kept, so a secret that was rotated away does not come back if a webhook is set again.",
        security: needsKey,
        responses: { "200": { ...json("WebhookRemoveResponse", "Whether there was one to remove."), headers: keyedHeaders }, ...errors(401, 403, 429, 503) },
      },
    },
    "/api/v1/webhook/rotate-secret": {
      post: {
        operationId: "rotateWebhookSecret",
        summary: "Give the webhook a new signing secret.",
        description: "Needs a Builder or Pro key. The old secret stops working at once.",
        security: needsKey,
        responses: { "200": { ...json("WebhookResponse", "The webhook with its new secret."), headers: keyedHeaders }, ...errors(401, 403, 404, 429, 503) },
      },
    },
    "/api/v1/webhook/deliveries": {
      get: {
        operationId: "listWebhookDeliveries",
        summary: "The last 20 events written for this key and what became of each.",
        description: "Needs a Builder or Pro key.",
        security: needsKey,
        responses: { "200": { ...json("WebhookDeliveries", "The recent deliveries."), headers: keyedHeaders }, ...errors(401, 403, 429, 503) },
      },
    },
    "/api/v1/agents/{chain}/{id}/history": {
      get: {
        operationId: "getAgentHistory",
        summary: "An agent's registry events and the public history of its claims.",
        description: "Needs a key. The same agent, hidden or not, as the plain lookup: a record the site hides answers 404 here too.",
        security: needsKey,
        parameters: [
          { name: "chain", in: "path", required: true, schema: { enum: CHAINS } },
          { name: "id", in: "path", required: true, description: "The registry token id (digits), or a Solana address.", schema: { type: "string" } },
          { name: "registry", in: "query", description: "Solana only, when more than one registry lists the address.", schema: { enum: ["solana_8004", "solana_said", "solana_registry", "solana_agenc"] } },
        ],
        responses: { "200": { ...json("HistoryResponse", "The agent's history."), headers: keyedHeaders }, ...errors(400, 401, 404, 409, 429, 503) },
      },
    },
    "/api/v1": {
      get: { operationId: "index", summary: "What this API is, its limits and its endpoints.", responses: { "200": { ...json("IndexResponse", "The API's own description."), headers: keyedHeaders }, ...errors(401, 429) } },
    },
    "/api/v1/openapi.json": {
      get: { operationId: "openapi", summary: "This document.", responses: { "200": { description: "The OpenAPI 3.1 document.", headers: keyedHeaders, content: { "application/json": { schema: { type: "object" } } } }, ...errors(401, 429) } },
    },
    "/api/v1/agents/search": {
      get: {
        operationId: "searchAgents",
        summary: "Search listed agents by name, host, registry key or wallet.",
        description: "Give exactly one of q, owner or host. Results are newest first, up to limit. owner and host are exact filters over the page the search returns. The search covers the Robinhood Chain, BNB Smart Chain and Solana registries.",
        parameters: [
          { name: "q", in: "query", description: "A name, a host, a registry key or a wallet. Two to 64 characters.", schema: { type: "string", minLength: 2, maxLength: 64 } },
          { name: "owner", in: "query", description: "The registering wallet, in full.", schema: { type: "string" } },
          { name: "host", in: "query", description: "The locator host, in full.", schema: { type: "string" } },
          { name: "chain", in: "query", description: "Limit the search to one chain.", schema: { enum: CHAINS } },
          { name: "limit", in: "query", description: "How many results, 1 to 25. Default 10.", schema: { type: "integer", minimum: 1, maximum: 25, default: 10 } },
        ],
        responses: { "200": { ...json("SearchResponse", "A page of results."), headers: keyedHeaders }, ...errors(400, 401, 429, 503) },
      },
    },
    "/api/v1/stats": {
      get: {
        operationId: "getStats",
        summary: "What the directory holds on each chain.",
        description: "Counts of the entries the directory lists on each chain the API serves, the registries behind them, how many registrations the registry holds where that is counted separately, how many entries were first seen in the last 24 hours, and when each chain was last read. They are the figures the chain tabs on the site show. The counts are kept for up to five minutes, so a change can take that long to show; as_of is when the answer was built. It takes no option.",
        responses: { "200": { ...json("StatsResponse", "The counts."), headers: keyedHeaders }, ...errors(400, 401, 429, 503) },
      },
    },
    "/api/v1/agents/{chain}/{id}": {
      get: {
        operationId: "getAgent",
        summary: "One agent, by chain and registry id.",
        description: "On robinhood and bnb the id is the registry token id. On solana it is the address. A hidden, withdrawn or closed agent is not served and answers 404 like one that was never listed. Past the free limit a caller with no key may pay for the call (x402) instead of waiting: the answer is 402 with the price, and a payment is charged only for an answer that was built and delivered.",
        parameters: [
          { name: "chain", in: "path", required: true, schema: { enum: CHAINS } },
          { name: "id", in: "path", required: true, description: "The registry token id (digits), or a Solana address.", schema: { type: "string" } },
          { name: "registry", in: "query", description: "Solana only, when more than one registry lists the address (the answer is 409 and names them).", schema: { enum: ["solana_8004", "solana_said", "solana_registry", "solana_agenc"] } },
          payParameter,
        ],
        responses: {
          "200": { ...json("AgentResponse", "The agent."), headers: { ...keyedHeaders, ...payResponseHeaders } },
          "402": paymentRequiredResponse("Past the free limit with no key. The body is the price and how to pay it; nothing was charged."),
          ...errors(400, 401, 404, 409, 429, 503),
        },
      },
    },
  },
  components: {
    schemas: {
      License: license,
      AgentSource: agentSource,
      Agent: agent,
      AgentResponse: agentResponse,
      SearchResult: searchResult,
      SearchResponse: searchResponse,
      StatsChain: statsChain,
      StatsResponse: statsResponse,
      IndexResponse: indexResponse,
      HistoryResponse: historyResponse,
      BatchRequest: batchRequest,
      BatchResponse: batchResponse,
      UsageResponse: usageResponse,
      CheckRequest: checkRequest,
      CheckResult: checkResult,
      CheckResponse: checkResponse,
      EvidencePacket: evidencePacket,
      VerifyResponse: verifyResponse,
      PaymentRequired: paymentRequired,
      WatchList: watchList,
      WatchAddRequest: watchAddRequest,
      WatchAddResponse: watchAddResponse,
      WatchRemoveResponse: watchRemoveResponse,
      WebhookRequest: webhookRequest,
      WebhookResponse: webhookResponse,
      WebhookRemoveResponse: webhookRemoveResponse,
      WebhookDeliveries: webhookDeliveries,
      ExportManifest: exportManifest,
      Error: errorResponse,
    },
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", description: "A key from /developers/keys, sent as Authorization: Bearer <key>. Optional on the public endpoints; a key that is wrong is refused with 401." },
    },
  },
} as const;

const REGISTRY_NAMES_TEXT = "The registry Nooscape read the agent from, by its name on Nooscape (erc8004, erc8004_bsc, solana_8004, solana_said, solana_registry, solana_agenc).";
const SEARCH_COVERS_TEXT = "The search covers the Robinhood Chain, BNB Smart Chain and Solana registries.";
const ID_TEXT = "On robinhood and bnb the id is the registry token id.";

const listed = (words: readonly string[]) => (words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);

/** A copy of the document in which each given replacement is made: an array by the object it is, a sentence by its words wherever they occur. */
function withReplacements<T>(node: T, arrays: ReadonlyMap<unknown, unknown>, sentences: ReadonlyMap<string, string>): T {
  if (typeof node === "string") {
    let text: string = node;
    for (const [from, to] of Array.from(sentences)) if (text.includes(from)) text = text.replace(from, to);
    return text as T;
  }
  if (Array.isArray(node)) {
    const swapped = arrays.get(node);
    return (swapped ?? node.map(item => withReplacements(item, arrays, sentences))) as T;
  }
  if (node !== null && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, withReplacements(value, arrays, sentences)])) as T;
  return node;
}

const specs = new Map<string, typeof API_V1_SPEC>();

/**
 * The document for the chains the API serves now (server/apiChains.ts). With Ethereum, Base and Arc all off it is
 * {@link API_V1_SPEC} itself, word for word. With one on, every list of chains names it, and so do the three sentences that name
 * the registries, and so does each list of the watchlist and the webhook, which cover every chain the API serves.
 */
export function apiV1SpecFor(chains: readonly string[]): typeof API_V1_SPEC {
  if (chains.length === CHAINS.length && chains.every((chain, index) => chain === CHAINS[index])) return API_V1_SPEC;
  const key = chains.join(",");
  const known = specs.get(key);
  if (known) return known;
  const extra = chains.filter((chain): chain is ExtraChainKey => chain in EXTRA_CHAIN_LABEL);
  const protocols = extra.map(extraProtocolOf);
  const made = withReplacements(
    API_V1_SPEC,
    new Map<unknown, unknown>([
      [CHAINS, [...chains]],
      [CHAINS_OR_NULL, [...chains, null]],
      [WATCH_CHAINS, [...chains]],
      [WATCH_CHAINS_OR_NULL, [...chains, null]],
    ]),
    new Map([
      [REGISTRY_NAMES_TEXT, `${REGISTRY_NAMES_TEXT.slice(0, -2)}${protocols.map(protocol => `, ${protocol}`).join("")}).`],
      [SEARCH_COVERS_TEXT, `The search covers the ${listed(["Robinhood Chain", "BNB Smart Chain", "Solana", ...extra.map(chain => EXTRA_CHAIN_LABEL[chain])])} registries.`],
      [ID_TEXT, `On ${listed(["robinhood", "bnb", ...extra])} the id is the registry token id.`],
    ]),
  );
  specs.set(key, made);
  return made;
}
