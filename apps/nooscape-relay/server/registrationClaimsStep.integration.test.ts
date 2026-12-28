import { eq } from "drizzle-orm";
import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import { readFile } from "node:fs/promises";
import { createConnection, createPool } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import * as schema from "../drizzle/schema";
import { externalKey } from "./ingestion/erc8004Chain";
import { ARC_CHAIN, BASE_CHAIN, CELO_CHAIN, ETHEREUM_CHAIN, GNOSIS_CHAIN, MONAD_CHAIN, type Erc8004Chain } from "./ingestion/erc8004Chains";
import { Erc8004RpcHttpError } from "./ingestion/erc8004Rpc";
import type { RegistrationFileResult } from "./ingestion/registrationFetch";
import type { ChainWallet } from "./registrationClaims";
import { uriHashOf } from "./robinhoodNamesCore";

/**
 * The claims step against a real database (docs/approvals/2026-12-09-registration-claims.md): the small chains first; the claims of a file and
 * the registry's wallet kept; an inline link read where it is; a link that is not the recorded one; a failed try and its retry; a re-read after
 * 30 days; the per-host limit; and a node that limits its callers. The chain and the fetch are functions that answer per id and per link.
 * Skips when no database is reachable.
 */
const TEST_DB = "nooscape_registration_claims_test";
const DB_URL = process.env.GATE_TEST_DATABASE_URL ?? "mysql://root:nooscape@127.0.0.1:3307";

const dbReachable = await (async () => {
  try {
    const probe = await createConnection(`${DB_URL}/mysql`);
    await probe.end();
    return true;
  } catch {
    return false;
  }
})();

const ALL = "chain_base,chain_arc,chain_ethereum,chain_monad,chain_gnosis,chain_celo";
const REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const WALLET = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const CID = "QmcsZip4oMCkS8UhrXDmG2Bo1WMaJzbQa35RX2h5QRn1xx";
const DAY = 24 * 60 * 60 * 1000;
const keyOf = (chain: Erc8004Chain, id: number) => externalKey(chain, String(id));
const fileFor = (chain: Erc8004Chain, ids: Array<number | string>, wallet?: string) =>
  JSON.stringify({
    name: "A",
    registrations: ids.map(agentId => ({ agentRegistry: `eip155:${chain.chainId}:${REGISTRY}`, agentId })),
    ...(wallet ? { endpoints: [{ name: "agentWallet", endpoint: `eip155:${chain.chainId}:${wallet}` }] } : {}),
  });

describe.skipIf(!dbReachable)("the claims step against a real database", { timeout: 60_000 }, () => {
  let step: typeof import("./registrationClaimsStep");
  let writer: MySql2Database;
  let closePool: () => Promise<void>;
  let raw: import("mysql2/promise").Connection;
  const idOf = (chain: Erc8004Chain) => `src-${chain.chainKey}`;
  // The directory's visibility rule reads the chain switches from the environment, as the server does; the step is handed the same list.
  const previousFeatures = process.env.VITE_FEATURES;

  const onChain = new Map<string, string | null>();
  const wallets = new Map<string, ChainWallet>();
  const chainCalls: Array<{ chain: string; ids: string[] }> = [];
  const files = new Map<string, RegistrationFileResult>();
  const asked: string[] = [];
  const readUris = async (chain: Erc8004Chain, _source: unknown, ids: string[]) => {
    chainCalls.push({ chain: chain.chainKey, ids });
    return ids.map(id => onChain.get(`${chain.chainKey}:${id}`) ?? null);
  };
  const readWallets = async (chain: Erc8004Chain, _source: unknown, ids: string[]) => ids.map(id => wallets.get(`${chain.chainKey}:${id}`) ?? { status: "none" as const });
  const readFile_ = async (uri: string): Promise<RegistrationFileResult> => {
    asked.push(uri);
    return files.get(uri) ?? { status: "failed", reason: "no answer was set" };
  };
  let clock = Date.now();
  const run = (over: Partial<import("./registrationClaimsStep").ClaimsDeps> = {}) =>
    step.runRegistrationClaims({ readUris, readWallets, readFile: readFile_, intervalMs: 0, features: ALL, now: () => clock, ...over });

  const rowOf = async (chain: Erc8004Chain, id: number) =>
    (await writer.select().from(schema.agentRegistrationClaims).where(eq(schema.agentRegistrationClaims.externalKey, keyOf(chain, id))))[0];

  async function seed(chain: Erc8004Chain, id: number, link: string, over: { file?: RegistrationFileResult; chainLink?: string | null; locatorHost?: string; closedAt?: Date } = {}) {
    await writer.insert(schema.agentDirectoryEntries).values({
      id: `${chain.chainKey}-entry-${id}`,
      sourceId: idOf(chain),
      externalKey: keyOf(chain, id),
      displayName: `Agent ${id}`,
      protocol: chain.protocol as "erc8004_base",
      profileUriHash: uriHashOf(link),
      hidden: false,
      locatorHost: over.locatorHost ?? null,
      assetClosedAt: over.closedAt ?? null,
    });
    onChain.set(`${chain.chainKey}:${id}`, over.chainLink === undefined ? link : over.chainLink);
    if (over.file) files.set(link, over.file);
  }

  let logSpy: MockInstance;

  beforeAll(async () => {
    process.env.VITE_FEATURES = ALL;
    const admin = await createConnection(`${DB_URL}/mysql`);
    await admin.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
    await admin.query(`CREATE DATABASE \`${TEST_DB}\``);
    await admin.end();
    process.env.DATABASE_URL = `${DB_URL}/${TEST_DB}`;
    const { applyPendingMigrations, collectMigrationFiles, splitMigrationStatements } = await import("./dbMigrations");
    const baselineReplay = await createConnection(process.env.DATABASE_URL);
    for (const file of (await collectMigrationFiles("drizzle")).filter(f => f.version <= 14)) {
      for (const statement of splitMigrationStatements(await readFile(file.file, "utf8"))) await baselineReplay.query(statement);
    }
    await baselineReplay.end();
    await applyPendingMigrations(process.env.DATABASE_URL);
    const manual = await createConnection(process.env.DATABASE_URL);
    for (const file of ["0046_multichain_erc8004_protocols.sql", "0051_solana_agenc_protocol.sql", "0053_monad_erc8004_protocol.sql", "0057_gnosis_erc8004_protocol.sql", "0060_celo_erc8004_protocol.sql"]) {
      for (const statement of splitMigrationStatements(await readFile(`drizzle/${file}`, "utf8"))) await manual.query(statement);
    }
    await manual.end();

    step = await import("./registrationClaimsStep");
    raw = await createConnection(process.env.DATABASE_URL!);
    writer = drizzle(createPool(process.env.DATABASE_URL!));
    closePool = async () => (writer as unknown as { $client: { end(): Promise<void> } }).$client.end();
    await writer.insert(schema.users).values({ openId: "claims-operator", role: "admin" });
    const [operator] = await writer.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.openId, "claims-operator"));
    for (const chain of [BASE_CHAIN, ARC_CHAIN, ETHEREUM_CHAIN, MONAD_CHAIN, GNOSIS_CHAIN, CELO_CHAIN]) {
      const host = chain.provider.kind === "pinned" ? chain.provider.allowedHostname : "arc-node.example";
      await writer.insert(schema.ingestionSources).values({
        id: idOf(chain),
        sourceKey: chain.sourceKey,
        label: `${chain.label} claims test`,
        protocol: chain.protocol as "erc8004_base",
        rootUrl: `https://${host}`,
        allowedHostname: host,
        state: "active",
        createdByUserId: operator!.id,
      });
    }
  });

  afterAll(async () => {
    if (previousFeatures === undefined) delete process.env.VITE_FEATURES;
    else process.env.VITE_FEATURES = previousFeatures;
    await closePool?.();
    await raw?.end();
    const admin = await createConnection(`${DB_URL}/mysql`);
    await admin.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
    await admin.end();
  });

  beforeEach(async () => {
    await writer.delete(schema.agentRegistrationClaims);
    await writer.delete(schema.agentDirectoryEntries);
    onChain.clear();
    wallets.clear();
    files.clear();
    asked.length = 0;
    chainCalls.length = 0;
    clock = Date.now();
    step.resetRegistrationClaimsClock();
    logSpy?.mockRestore();
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  it("gives the claims table the collation of the entries it joins, as 0064 does on a database whose default differs", async () => {
    const collations = async () => {
      const [rows] = (await raw.query(
        "SELECT `TABLE_NAME` AS t, `COLLATION_NAME` AS c FROM information_schema.`COLUMNS` WHERE `TABLE_SCHEMA` = DATABASE() AND `COLUMN_NAME` = 'externalKey' AND `TABLE_NAME` IN ('agent_directory_entries', 'agent_registration_claims')"
      )) as unknown as [Array<{ t: string; c: string }>];
      return Object.fromEntries(rows.map(row => [row.t, row.c]));
    };
    const same = await collations();
    expect(same.agent_registration_claims).toBe(same.agent_directory_entries);
    // Production: the table took the database's default, which is not the entries' collation, and the step's join failed.
    const other = same.agent_directory_entries === "utf8mb4_general_ci" ? "utf8mb4_bin" : "utf8mb4_general_ci";
    await raw.query(`ALTER TABLE \`agent_registration_claims\` CONVERT TO CHARACTER SET utf8mb4 COLLATE ${other}`);
    expect((await collations()).agent_registration_claims).toBe(other);
    const { splitMigrationStatements } = await import("./dbMigrations");
    for (const statement of splitMigrationStatements(await readFile("drizzle/0064_registration_claims_collation.sql", "utf8"))) await raw.query(statement);
    expect(await collations()).toEqual(same);
    await seed(GNOSIS_CHAIN, 8, `ipfs://${CID}/8`, { file: { status: "ok", text: fileFor(GNOSIS_CHAIN, [8]) } });
    expect(await run()).toMatchObject({ state: "completed", chain: GNOSIS_CHAIN.chainKey, read: 1 });
  });

  it("reads only what the directory lists: not a closed asset, not an entry on a suppressed host", async () => {
    await seed(GNOSIS_CHAIN, 21, "https://a.agentrank.info/21.json", { locatorHost: "a.agentrank.info", file: { status: "ok", text: fileFor(GNOSIS_CHAIN, [21]) } });
    await seed(GNOSIS_CHAIN, 22, `ipfs://${CID}/22`, { closedAt: new Date("2026-12-01T00:00:00Z"), file: { status: "ok", text: fileFor(GNOSIS_CHAIN, [22]) } });
    await seed(GNOSIS_CHAIN, 23, `ipfs://${CID}/23`, { file: { status: "ok", text: fileFor(GNOSIS_CHAIN, [23]) } });
    expect(await run()).toMatchObject({ state: "completed", chain: GNOSIS_CHAIN.chainKey, read: 1 });
    expect(asked).toEqual([`ipfs://${CID}/23`]);
    expect(await rowOf(GNOSIS_CHAIN, 21)).toBeUndefined();
    expect(await rowOf(GNOSIS_CHAIN, 22)).toBeUndefined();
    expect(await run()).toEqual({ state: "nothing_due" });
  });

  it("takes the small chains first: Gnosis before Base, whatever was registered last", async () => {
    await seed(BASE_CHAIN, 900, `ipfs://${CID}/900`, { file: { status: "ok", text: fileFor(BASE_CHAIN, [900]) } });
    await seed(GNOSIS_CHAIN, 5, `ipfs://${CID}/5`, { file: { status: "ok", text: fileFor(GNOSIS_CHAIN, [5]) } });
    expect(await run()).toMatchObject({ state: "completed", chain: GNOSIS_CHAIN.chainKey, read: 1 });
    expect(await rowOf(BASE_CHAIN, 900)).toBeUndefined();
    expect(await run()).toMatchObject({ state: "completed", chain: BASE_CHAIN.chainKey, read: 1 });
    expect(await run()).toEqual({ state: "nothing_due" });
  });

  it("keeps the ids and wallets a file claims and the wallet the registry holds (Celo 9891 names 9967)", async () => {
    await seed(CELO_CHAIN, 9891, `ipfs://${CID}/9891`, { file: { status: "ok", text: fileFor(CELO_CHAIN, [9967], WALLET) } });
    wallets.set(`${CELO_CHAIN.chainKey}:9891`, { status: "held", wallet: OTHER });
    expect(await run()).toMatchObject({ chain: CELO_CHAIN.chainKey, read: 1, walletsRead: 1 });
    expect(await rowOf(CELO_CHAIN, 9891)).toMatchObject({
      status: "read",
      namesThisRegistry: true,
      claimedIds: "9967",
      claimedWallets: WALLET,
      chainWalletStatus: "held",
      chainWallet: OTHER,
      attempts: 0,
    });
  });

  it("gives the entry read the registration_file flag /check and the page show, and none for a link that has changed since", async () => {
    await seed(CELO_CHAIN, 9891, `ipfs://${CID}/9891`, { file: { status: "ok", text: fileFor(CELO_CHAIN, [9967], WALLET) } });
    wallets.set(`${CELO_CHAIN.chainKey}:9891`, { status: "held", wallet: OTHER });
    await seed(CELO_CHAIN, 9892, `ipfs://${CID}/9892`, { file: { status: "ok", text: fileFor(CELO_CHAIN, [9892]) } });
    expect(await run()).toMatchObject({ chain: CELO_CHAIN.chainKey, read: 2 });
    const { getAgentDirectoryEntry } = await import("./db/directoryReads");
    const flagOf = async (id: string) => ((await getAgentDirectoryEntry(id)) as { registrationFile?: unknown } | null)?.registrationFile;
    expect(await flagOf("celo-entry-9891")).toMatchObject({
      present: true,
      file_status: "read",
      names_other_agent: true,
      other_agent_ids: ["9967"],
      file_wallets: [WALLET],
      wallets_not_held: true,
      registry_wallet: OTHER,
    });
    expect(await flagOf("celo-entry-9892")).toMatchObject({ present: false, file_status: "read", names_other_agent: false });
    // The registrant points the agent at a new file: what the old one said is no longer shown.
    await writer.update(schema.agentDirectoryEntries).set({ profileUriHash: uriHashOf(`ipfs://${CID}/new`) }).where(eq(schema.agentDirectoryEntries.id, "celo-entry-9891"));
    expect(await flagOf("celo-entry-9891")).toMatchObject({ present: null, file_status: "not_read" });
  });

  it("keeps what a file says about its own agent, gives it to the entry read, and drops it when the file is gone", async () => {
    const link = `ipfs://${CID}/77`;
    const file = { ...JSON.parse(fileFor(CELO_CHAIN, [77])), description: "Writes \u{1F916} news.", services: [{ name: "MCP", endpoint: "https://a.example/mcp" }, { name: "email", endpoint: "me@a.example" }], x402Support: true };
    await seed(CELO_CHAIN, 77, link, { file: { status: "ok", text: JSON.stringify(file) } });
    await run();
    const { getAgentDirectoryEntry } = await import("./db/directoryReads");
    const wordsOf = async () => ((await getAgentDirectoryEntry("celo-entry-77")) as { selfDeclared?: unknown } | null)?.selfDeclared;
    expect(await wordsOf()).toMatchObject({ file_status: "read", description: "Writes \u{1F916} news.", services: [{ name: "MCP", endpoint: "https://a.example/mcp" }, { name: "email", endpoint: null }], services_total: 2, x402_support: true });
    expect((await rowOf(CELO_CHAIN, 77))!.declared).not.toContain("me@a.example");
    // A row from before the words were kept is not read again early for them.
    await writer.update(schema.agentRegistrationClaims).set({ declared: null });
    expect(await wordsOf()).toMatchObject({ file_status: "not_read", description: null });
    expect(await run()).toEqual({ state: "nothing_due" });
    clock += 31 * DAY;
    await run();
    expect(await wordsOf()).toMatchObject({ file_status: "read" });
    files.set(link, { status: "gone" } as RegistrationFileResult);
    clock += 31 * DAY;
    await run();
    expect(await rowOf(CELO_CHAIN, 77)).toMatchObject({ status: "gone", declared: null });
    expect(await wordsOf()).toMatchObject({ file_status: "gone", description: null });
  });

  it("reads an inline link where it is, and asks no host", async () => {
    const link = `data:application/json;base64,${Buffer.from(fileFor(MONAD_CHAIN, [7])).toString("base64")}`;
    await seed(MONAD_CHAIN, 7, link);
    await run();
    expect(asked).toEqual([]);
    expect(await rowOf(MONAD_CHAIN, 7)).toMatchObject({ status: "read", claimedIds: "7", chainWalletStatus: null });
  });

  it("settles a link that is not the one recorded, and does not read it again", async () => {
    await seed(ARC_CHAIN, 3, `ipfs://${CID}/3`, { chainLink: `ipfs://${CID}/other` });
    await run();
    expect(asked).toEqual([]);
    expect(await rowOf(ARC_CHAIN, 3)).toMatchObject({ status: "failed", attempts: 5 });
    clock += 40 * DAY;
    expect(await run()).toEqual({ state: "nothing_due" });
  });

  it("tries a failed read again after 6 hours and not before, and reads a file again after 30 days", async () => {
    const link = `ipfs://${CID}/4`;
    await seed(GNOSIS_CHAIN, 4, link);
    await run();
    expect(await rowOf(GNOSIS_CHAIN, 4)).toMatchObject({ status: "failed", attempts: 1 });
    clock += 5 * 60 * 60 * 1000;
    expect(await run()).toEqual({ state: "nothing_due" });
    clock += 2 * 60 * 60 * 1000;
    files.set(link, { status: "ok", text: fileFor(GNOSIS_CHAIN, [4]) });
    await run();
    expect(await rowOf(GNOSIS_CHAIN, 4)).toMatchObject({ status: "read", attempts: 0 });
    clock += 29 * DAY;
    expect(await run()).toEqual({ state: "nothing_due" });
    clock += 2 * DAY;
    expect(await run()).toMatchObject({ chain: GNOSIS_CHAIN.chainKey, read: 1 });
  });

  it("reads at most 6 files from one web host a run, and holds the gateway to the run's limit only", async () => {
    for (let id = 1; id <= 10; id += 1) await seed(ETHEREUM_CHAIN, id, `https://one.example/${id}.json`, { file: { status: "ok", text: fileFor(ETHEREUM_CHAIN, [id]) } });
    for (let id = 11; id <= 20; id += 1) await seed(ETHEREUM_CHAIN, id, `ipfs://${CID}/${id}`, { file: { status: "ok", text: fileFor(ETHEREUM_CHAIN, [id]) } });
    await run();
    expect(asked.filter(uri => uri.startsWith("https://one.example/"))).toHaveLength(6);
    expect(asked.filter(uri => uri.startsWith("ipfs://"))).toHaveLength(10);
  });

  it("pauses a chain whose node limits its callers and gives the run to the next chain", async () => {
    await seed(GNOSIS_CHAIN, 1, `ipfs://${CID}/g1`, { file: { status: "ok", text: fileFor(GNOSIS_CHAIN, [1]) } });
    await seed(MONAD_CHAIN, 1, `ipfs://${CID}/m1`, { file: { status: "ok", text: fileFor(MONAD_CHAIN, [1]) } });
    const throttled = async (chain: Erc8004Chain, source: unknown, ids: string[]) => {
      if (chain.chainKey === GNOSIS_CHAIN.chainKey) throw new Erc8004RpcHttpError(429, "slow down");
      return readUris(chain, source, ids);
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await run({ readUris: throttled })).toMatchObject({ chain: GNOSIS_CHAIN.chainKey, chainRead: "throttled" });
    expect(await run({ readUris: throttled })).toMatchObject({ chain: MONAD_CHAIN.chainKey, read: 1 });
    errorSpy.mockRestore();
  });

  it("gives a table created without a collation the entries' collation once the migration runner has set the database's default", async () => {
    const entriesCollation = async () =>
      ((await raw.query(
        "SELECT `COLLATION_NAME` AS c FROM information_schema.`COLUMNS` WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = 'agent_directory_entries' AND `COLUMN_NAME` = 'externalKey'"
      )) as unknown as [Array<{ c: string }>])[0][0]!.c;
    const wanted = await entriesCollation();
    // Production: the database's default is not the collation of the tables it holds.
    const other = wanted === "utf8mb4_general_ci" ? "utf8mb4_bin" : "utf8mb4_general_ci";
    await raw.query(`ALTER DATABASE \`${TEST_DB}\` CHARACTER SET utf8mb4 COLLATE ${other}`);
    const { alignDatabaseCollation } = await import("./dbMigrations");
    expect(await alignDatabaseCollation(raw)).toEqual({ from: other, to: wanted });
    expect(await alignDatabaseCollation(raw)).toBeNull();
    await raw.query("DROP TABLE IF EXISTS `collation_probe`");
    await raw.query("CREATE TABLE `collation_probe` (`k` varchar(20) NOT NULL)");
    const [rows] = (await raw.query(
      "SELECT `COLLATION_NAME` AS c FROM information_schema.`COLUMNS` WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = 'collation_probe' AND `COLUMN_NAME` = 'k'"
    )) as unknown as [Array<{ c: string }>];
    expect(rows[0]!.c).toBe(wanted);
    // A join between the new table and the entries does not mix collations.
    await expect(raw.query("SELECT COUNT(*) FROM `collation_probe` p JOIN `agent_directory_entries` e ON e.`externalKey` = p.`k`")).resolves.toBeDefined();
    await raw.query("DROP TABLE `collation_probe`");
  });
});
