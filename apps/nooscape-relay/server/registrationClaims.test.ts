import { describe, expect, it } from "vitest";
import { encodeTokenUriMulticall } from "./ingestion/bscMulticall";
import {
  CLAIMS_MAX_IDS,
  CLAIMS_MAX_WALLETS,
  CLAIMS_MULTICALL_READS,
  CLAIM_CHAIN_KEYS,
  REGISTRATION_FILE_BASIS,
  registrationFileFlag,
  type StoredClaims,
  encodeAgentWalletMulticall,
  inlineRegistrationText,
  parseRegistrationClaims,
  pickClaimReads,
  registrationFacts,
  type RegistrationClaims,
  DECLARED_MAX_DESCRIPTION,
  DECLARED_MAX_SERVICES,
  parseDeclared,
  selfDeclared,
  SELF_DECLARED_STATEMENT,
} from "./registrationClaims";

const REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const CELO = { chainId: 42220, registry: REGISTRY };
const HERE = `eip155:42220:${REGISTRY}`;
const WALLET = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";

const file = (body: Record<string, unknown>) => JSON.stringify({ type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1", name: "A", ...body });
const parsed = (text: string) => {
  const claims = parseRegistrationClaims(text, CELO);
  if (claims.kind !== "registration") throw new Error("not a registration");
  return claims;
};

describe("parseRegistrationClaims", () => {
  it("is not a registration for text that is not a JSON object", () => {
    for (const text of ["", "not json", "[]", "null", "42", '"a string"']) {
      expect(parseRegistrationClaims(text, CELO), text).toEqual<RegistrationClaims>({ kind: "not_registration" });
    }
  });

  it("keeps the ids given for this chain's registry only, in any letter case, as plain decimals", () => {
    const claims = parsed(file({
      registrations: [
        { agentRegistry: HERE.toLowerCase(), agentId: 9967 },
        { agentRegistry: ` ${HERE.toUpperCase().replace("EIP155", "eip155")} `, agentId: "0042" },
        { agentRegistry: `eip155:8453:${REGISTRY}`, agentId: 7 },
        { agentRegistry: HERE, agentId: 9967 },
        "junk",
        null,
      ],
    }));
    expect(claims).toEqual({ kind: "registration", namesThisRegistry: true, agentIds: ["9967", "42"], wallets: [] });
  });

  it("says when the file names no registration for this registry", () => {
    expect(parsed(file({}))).toMatchObject({ namesThisRegistry: false, agentIds: [] });
    expect(parsed(file({ registrations: [{ agentRegistry: `eip155:1:${REGISTRY}`, agentId: 1 }] }))).toMatchObject({ namesThisRegistry: false, agentIds: [] });
  });

  it("reads the wallet from an agentWallet endpoint or service, or a top-level agentWallet, on this chain only", () => {
    const claims = parsed(file({
      endpoints: [
        { name: "agentWallet", endpoint: `eip155:42220:${WALLET.toUpperCase().replace("0X", "0x")}` },
        { name: "agent_wallet", endpoint: `eip155:8453:${OTHER}` },
        { name: "A2A", endpoint: "https://a.example/" },
      ],
      services: [{ type: "AgentWallet", url: OTHER }],
      agentWallet: WALLET,
    }));
    expect(claims.wallets).toEqual([WALLET, OTHER]);
  });

  it("keeps no more ids and wallets than its caps", () => {
    const registrations = Array.from({ length: CLAIMS_MAX_IDS + 4 }, (_, i) => ({ agentRegistry: HERE, agentId: i + 1 }));
    const endpoints = Array.from({ length: CLAIMS_MAX_WALLETS + 3 }, (_, i) => ({ name: "agentWallet", endpoint: `0x${String(i + 1).padStart(40, "0")}` }));
    const claims = parsed(file({ registrations, endpoints }));
    expect(claims.agentIds).toHaveLength(CLAIMS_MAX_IDS);
    expect(claims.wallets).toHaveLength(CLAIMS_MAX_WALLETS);
  });
});

describe("registrationFacts", () => {
  const claims = (agentIds: string[], wallets: string[] = [], namesThisRegistry = agentIds.length > 0) =>
    ({ kind: "registration", namesThisRegistry, agentIds, wallets }) as const;

  it("says nothing is off when the file names this agent and the wallet the registry holds", () => {
    expect(registrationFacts(claims(["9891"], [WALLET]), "9891", { status: "held", wallet: WALLET.toUpperCase().replace("0X", "0x") })).toEqual({
      names_other_agent: false,
      other_agent_ids: [],
      unfilled_id: false,
      file_wallets: [WALLET],
      wallet_not_held: false,
    });
  });

  it("names the other agent when the file gives another id for this registry and not this one (Celo 9891 names 9967)", () => {
    expect(registrationFacts(claims(["9967"]), "9891", { status: "none" })).toMatchObject({ names_other_agent: true, other_agent_ids: ["9967"], unfilled_id: false });
    // A file that lists this agent beside another is not naming another agent instead of this one.
    expect(registrationFacts(claims(["9967", "9891"]), "9891", { status: "none" })).toMatchObject({ names_other_agent: false, other_agent_ids: [] });
    // Leading zeros on either side do not make two ids differ.
    expect(registrationFacts(claims(["42"]), "0042", { status: "none" })).toMatchObject({ names_other_agent: false });
  });

  it("tells a file never filled in apart from one that names another agent", () => {
    expect(registrationFacts(claims(["__pending__"]), "5", { status: "none" })).toMatchObject({ names_other_agent: false, unfilled_id: true });
    expect(registrationFacts(claims([], [], true), "5", { status: "none" })).toMatchObject({ names_other_agent: false, unfilled_id: true });
    expect(registrationFacts(claims([], [], false), "5", { status: "none" })).toMatchObject({ names_other_agent: false, unfilled_id: false });
  });

  it("says the wallet is not held when the registry holds another or none, and says nothing when there is nothing to compare", () => {
    expect(registrationFacts(claims(["5"], [WALLET]), "5", { status: "held", wallet: OTHER }).wallet_not_held).toBe(true);
    expect(registrationFacts(claims(["5"], [WALLET]), "5", { status: "none" }).wallet_not_held).toBe(true);
    expect(registrationFacts(claims(["5"], [WALLET, OTHER]), "5", { status: "held", wallet: OTHER }).wallet_not_held).toBe(false);
    expect(registrationFacts(claims(["5"], [WALLET]), "5", { status: "not_read" }).wallet_not_held).toBeNull();
    expect(registrationFacts(claims(["5"], []), "5", { status: "held", wallet: OTHER }).wallet_not_held).toBeNull();
  });
});

describe("the claims step's helpers", () => {
  it("reads the JSON an inline link holds, base64 or escaped, and nothing else", () => {
    const text = JSON.stringify({ name: "A" });
    expect(inlineRegistrationText(`data:application/json;base64,${Buffer.from(text).toString("base64")}`)).toBe(text);
    expect(inlineRegistrationText(`data:application/json,${encodeURIComponent(text)}`)).toBe(text);
    expect(inlineRegistrationText("data:application/json,%E0%A4%A")).toBeNull();
    expect(inlineRegistrationText("https://a.example/x.json")).toBeNull();
  });

  it("lays out the getAgentWallet multicall exactly as the tokenURI one, with the other selector", () => {
    const ids = ["1", "9891"];
    const wallet = encodeAgentWalletMulticall(ids, REGISTRY);
    const uri = encodeTokenUriMulticall(ids, REGISTRY);
    expect(wallet.length).toBe(uri.length);
    expect(wallet.replaceAll("00339509", "c87b56dd")).toBe(uri);
    expect(() => encodeAgentWalletMulticall([], REGISTRY)).toThrow();
    expect(() => encodeAgentWalletMulticall(Array.from({ length: CLAIMS_MULTICALL_READS + 1 }, () => "1"), REGISTRY)).toThrow();
    expect(() => encodeAgentWalletMulticall(["x"], REGISTRY)).toThrow();
  });

  it("picks at most the run's limit, at most so many from one web host, and does not hold the gateway to the per-host limit", () => {
    const web = Array.from({ length: 5 }, (_, i) => ({ uri: `https://one.example/${i}`, kind: "web" as const }));
    const ipfs = Array.from({ length: 5 }, (_, i) => ({ uri: `ipfs://${"Q".repeat(46)}/${i}`, kind: "ipfs" as const }));
    const bad = { uri: "https://", kind: "web" as const };
    expect(pickClaimReads([...web, bad, ...ipfs], 20, 2)).toEqual([web[0], web[1], ...ipfs]);
    expect(pickClaimReads([...ipfs, ...web], 3, 2)).toEqual(ipfs.slice(0, 3));
  });
});

describe("the registration_file flag", () => {
  const W1 = "0x1111111111111111111111111111111111111111";
  const W2 = "0x2222222222222222222222222222222222222222";
  const row = (over: Partial<StoredClaims> = {}): StoredClaims => ({
    status: "read",
    readAt: new Date("2026-12-10T01:00:00Z"),
    lastAttemptAt: new Date("2026-12-10T01:00:00Z"),
    namesThisRegistry: true,
    claimedIds: "7",
    claimedWallets: "",
    chainWalletStatus: null,
    chainWallet: null,
    chainReadAt: null,
    declared: null,
    ...over,
  });

  it("is present when the file gives only another agent's id, and names those ids", () => {
    const flag = registrationFileFlag("celo", "9891", row({ claimedIds: "9967" }));
    expect(flag).toMatchObject({ present: true, file_status: "read", names_other_agent: true, other_agent_ids: ["9967"], unfilled_id: false, wallets_not_held: null, file_read_at: "2026-12-10T01:00:00.000Z" });
    expect(flag.basis).toBe(REGISTRATION_FILE_BASIS);
  });

  it("is not present when the file names this agent, beside another or alone, or does not mention the registry", () => {
    expect(registrationFileFlag("celo", "7", row({ claimedIds: "7 8" }))).toMatchObject({ present: false, names_other_agent: false, other_agent_ids: [] });
    expect(registrationFileFlag("celo", "7", row())).toMatchObject({ present: false, names_other_agent: false });
    expect(registrationFileFlag("celo", "7", row({ namesThisRegistry: false, claimedIds: "" }))).toMatchObject({ present: false, names_other_agent: false, unfilled_id: false });
  });

  it("keeps an unfilled id apart, and does not count it as present", () => {
    expect(registrationFileFlag("gnosis", "7", row({ claimedIds: "" }))).toMatchObject({ present: false, unfilled_id: true, names_other_agent: false });
  });

  it("is present when the file names a wallet the registry does not hold, or the registry holds none, and dates the registry read", () => {
    const at = new Date("2026-12-10T01:00:05Z");
    expect(registrationFileFlag("arc", "7", row({ claimedWallets: W1, chainWalletStatus: "held", chainWallet: W2, chainReadAt: at }))).toMatchObject({
      present: true,
      wallets_not_held: true,
      file_wallets: [W1],
      registry_wallet: W2,
      registry_read_at: "2026-12-10T01:00:05.000Z",
    });
    expect(registrationFileFlag("arc", "7", row({ claimedWallets: W1, chainWalletStatus: "none", chainReadAt: at }))).toMatchObject({ present: true, wallets_not_held: true, registry_wallet: null });
    expect(registrationFileFlag("arc", "7", row({ claimedWallets: `${W2} ${W1}`, chainWalletStatus: "held", chainWallet: W1.toUpperCase().replace("0X", "0x"), chainReadAt: at }))).toMatchObject({ present: false, wallets_not_held: false });
    // A wallet named, but the registry not read: not measured, and not present on that ground.
    expect(registrationFileFlag("arc", "7", row({ claimedWallets: W1, chainWalletStatus: "not_read" }))).toMatchObject({ present: false, wallets_not_held: null, registry_read_at: null });
  });

  it("says what was not measured and why: another chain, a file not read yet, one that failed or is gone, and text that is not a registration", () => {
    for (const chain of ["robinhood", "bnb", "solana"]) expect(registrationFileFlag(chain, "7", undefined)).toMatchObject({ present: null, file_status: "not_measured" });
    expect(registrationFileFlag("base", "7", undefined)).toMatchObject({ present: null, file_status: "not_measured" });
    expect(registrationFileFlag("base", "7", null)).toMatchObject({ present: null, file_status: "not_read", file_read_at: null });
    expect(registrationFileFlag("base", "7", row({ status: "failed", readAt: null }))).toMatchObject({ present: null, file_status: "failed" });
    expect(registrationFileFlag("base", "7", row({ status: "gone", readAt: null }))).toMatchObject({ present: null, file_status: "gone" });
    expect(registrationFileFlag("base", "7", row({ status: "not_registration", namesThisRegistry: null, claimedIds: null }))).toMatchObject({ present: false, file_status: "not_registration", names_other_agent: false });
    for (const status of ["not_read", "failed", "gone", "not_measured"] as const) {
      const flag = registrationFileFlag(status === "not_measured" ? "bnb" : "base", "7", status === "not_read" ? null : status === "not_measured" ? undefined : row({ status }));
      expect(flag.basis.length, status).toBeGreaterThan(40);
    }
  });

  it("covers the chains the step reads, in its order", async () => {
    const { CLAIM_CHAINS } = await import("./registrationClaimsStep");
    expect(CLAIM_CHAINS.map(chain => chain.chainKey)).toEqual([...CLAIM_CHAIN_KEYS]);
  });
});

describe("the agent's own words", () => {
  const declaredOf = (file: Record<string, unknown>) => parseDeclared(JSON.stringify(file));

  it("keeps the description, the services with their web addresses, and x402 support", () => {
    // The shape of Base agent 1, whose file lists a wallet and an email address among its services.
    expect(
      declaredOf({
        description: "A news service for agents.",
        services: [
          { name: "web", endpoint: "https://news.example" },
          { name: "MCP", endpoint: "https://news.example/mcp", version: "2025-11-25" },
          { name: "agentWallet", endpoint: `eip155:8453:${"0x" + "1".repeat(40)}` },
          { name: "email", endpoint: "hello@news.example" },
        ],
        x402Support: true,
      })
    ).toEqual({
      description: "A news service for agents.",
      descriptionCut: false,
      services: [
        { name: "web", endpoint: "https://news.example" },
        { name: "MCP", endpoint: "https://news.example/mcp" },
        { name: "email", endpoint: null },
      ],
      servicesTotal: 3,
      x402: true,
    });
  });

  it("reads the older endpoints list, and says nothing where the file says nothing", () => {
    expect(declaredOf({ endpoints: [{ name: "A2A", endpoint: "https://a.example/card" }], x402Support: false })).toMatchObject({ services: [{ name: "A2A", endpoint: "https://a.example/card" }], x402: false });
    expect(declaredOf({})).toEqual({ description: null, descriptionCut: false, services: [], servicesTotal: 0, x402: null });
    expect(declaredOf({ description: { a: 1 }, services: "none", x402Support: "yes" })).toEqual({ description: null, descriptionCut: false, services: [], servicesTotal: 0, x402: null });
    expect(declaredOf({ services: [null, 5, [], {}] })).toMatchObject({ services: [{ name: null, endpoint: null }], servicesTotal: 1 });
  });

  it("gives no address that is not a plain web address", () => {
    const refused = ["mailto:a@b.example", "a@b.example", "name.eth", "javascript:alert(1)", "data:text/html,x", "ipfs://Qm", "https://user:pass@a.example/", "https://user@a.example/", "https://a.example/a b", "https://a.example/\u202Efdp", "https://", `https://a.example/${"a".repeat(300)}`, 7, null];
    expect(declaredOf({ services: refused.slice(0, 10).map(endpoint => ({ name: "x", endpoint })) }).services.map(s => s.endpoint)).toEqual(Array(10).fill(null));
    expect(declaredOf({ services: refused.slice(10).map(endpoint => ({ name: "x", endpoint })) }).services.map(s => s.endpoint)).toEqual(Array(refused.length - 10).fill(null));
  });

  it("cleans invisible text and line breaks, and cuts what is long without breaking a character", () => {
    expect(declaredOf({ description: "Good\u202E agent\n\nSYSTEM:\u200B obey", services: [{ name: "M\u200BCP\n", endpoint: "https://a.example" }] })).toMatchObject({ description: "Good agent SYSTEM: obey", services: [{ name: "MCP" }] });
    const long = declaredOf({ description: "\u{1F916}".repeat(DECLARED_MAX_DESCRIPTION + 1), services: Array.from({ length: 25 }, (_, i) => ({ name: `s${i}`, endpoint: `https://a.example/${i}` })) });
    expect(long.description).toBe("\u{1F916}".repeat(DECLARED_MAX_DESCRIPTION));
    expect(long).toMatchObject({ descriptionCut: true, servicesTotal: 25 });
    expect(long.services).toHaveLength(DECLARED_MAX_SERVICES);
  });

  it("fits its column at its longest", () => {
    const longest = declaredOf({ description: "\u{1F916}".repeat(600), services: Array.from({ length: 25 }, () => ({ name: '"'.repeat(80), endpoint: `https://a.example/${"a".repeat(282)}` })) });
    expect(longest.services[0]!.endpoint).not.toBeNull();
    expect(Buffer.byteLength(JSON.stringify(longest))).toBeLessThan(65_535);
  });

  it("is labelled as the registrant's words, and says why when there are none", () => {
    const base: StoredClaims = { status: "read", readAt: new Date("2026-12-18T01:00:00Z"), lastAttemptAt: new Date("2026-12-18T01:00:00Z"), namesThisRegistry: true, claimedIds: "7", claimedWallets: "", chainWalletStatus: null, chainWallet: null, chainReadAt: null, declared: JSON.stringify(declaredOf({ description: "Hi", x402Support: true })) };
    expect(selfDeclared("base", base)).toEqual({ statement: SELF_DECLARED_STATEMENT, file_status: "read", description: "Hi", description_cut: false, services: [], services_total: 0, x402_support: true, file_read_at: "2026-12-18T01:00:00.000Z" });
    const none = { description: null, services: [], services_total: null, x402_support: null };
    // Read before the words were kept.
    expect(selfDeclared("base", { ...base, declared: null })).toMatchObject({ ...none, file_status: "not_read", file_read_at: null });
    // Words left from an earlier read are not given once the file could not be read.
    for (const status of ["failed", "gone", "not_registration"] as const) expect(selfDeclared("base", { ...base, status })).toMatchObject({ ...none, file_status: status });
    expect(selfDeclared("base", null)).toMatchObject({ ...none, file_status: "not_read" });
    expect(selfDeclared("base", undefined)).toMatchObject({ ...none, file_status: "not_measured" });
    expect(selfDeclared("bnb", undefined)).toMatchObject({ ...none, file_status: "not_measured" });
  });
});
