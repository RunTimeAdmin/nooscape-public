import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import { readFile } from "node:fs/promises";
import { createConnection, createPool } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import * as schema from "../drizzle/schema";
import type { SafeFetchReason, SafeFetchResult } from "./safeFetch";

/**
 * The payee step against a real database (docs/approvals/2026-12-16-x402-seller-payees.md): which hosts it takes and which it leaves, the search and
 * the pin, the daily watch, a payee that changes, the retries, a pin that is let go, the cap and the clock. The hosts are a table of answers.
 * Skips when no database is reachable.
 */
const TEST_DB = "nooscape_x402_payees_test";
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

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const BASE = "eip155:8453";
const A = "0x1111111111111111111111111111111111111111";
const B = "0x2222222222222222222222222222222222222222";
const SOL = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

const ok = (status: number, body: unknown = {}): SafeFetchResult => ({
  ok: true, url: "", status, headers: {}, body: Buffer.from(JSON.stringify(body)), truncated: false, bodySha256: "", address: null, tlsProtocol: null, redirects: [], latencyMs: 1,
});
const no = (reason: SafeFetchReason): SafeFetchResult => ({ ok: false, reason, detail: reason, url: "", redirects: [], latencyMs: 1 });
const asks = (...payees: Array<[string, string]>) => ok(402, { accepts: payees.map(([network, payTo]) => ({ network, payTo })) });

describe.skipIf(!dbReachable)("the payee step against a real database", { timeout: 60_000 }, () => {
  let step: typeof import("./x402PayeesStep");
  let writer: MySql2Database;
  let logSpy: MockInstance;
  let clock = 0;
  let entries = 0;
  const answers = new Map<string, SafeFetchResult>();
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    return answers.get(url) ?? ok(404);
  };
  const run = (over: Partial<import("./x402PayeesStep").X402PayeesDeps> = {}) => step.runX402Payees({ fetch, intervalMs: 0, now: () => clock, ...over });
  const hosts = async () => Object.fromEntries((await writer.select().from(schema.x402Hosts)).map(row => [row.host, row]));
  const payees = () => writer.select().from(schema.x402HostPayees).orderBy(schema.x402HostPayees.firstSeenAt, schema.x402HostPayees.payTo);

  async function list(host: string | null, over: { sourceId?: string; protocol?: "solana_8004" | "a2a"; hidden?: boolean } = {}) {
    entries += 1;
    await writer.insert(schema.agentDirectoryEntries).values({
      id: `entry-${entries}`, sourceId: over.sourceId ?? "src-chain", externalKey: `key-${entries}`, displayName: `Agent ${entries}`, protocol: over.protocol ?? "solana_8004", hidden: over.hidden ?? false, locatorHost: host,
    });
  }
  /** A listed host whose x402 file names `/pay`, which answers with `answer`. */
  async function seller(host: string, answer: SafeFetchResult) {
    await list(host);
    answers.set(`https://${host}/.well-known/x402`, ok(200, { resources: ["/pay"] }));
    answers.set(`https://${host}/pay`, answer);
  }

  beforeAll(async () => {
    const admin = await createConnection(`${DB_URL}/mysql`);
    await admin.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
    await admin.query(`CREATE DATABASE \`${TEST_DB}\``);
    await admin.end();
    process.env.DATABASE_URL = `${DB_URL}/${TEST_DB}`;
    const { applyPendingMigrations, collectMigrationFiles, splitMigrationStatements } = await import("./dbMigrations");
    const baseline = await createConnection(process.env.DATABASE_URL);
    for (const file of (await collectMigrationFiles("drizzle")).filter(f => f.version <= 14)) {
      for (const statement of splitMigrationStatements(await readFile(file.file, "utf8"))) await baseline.query(statement);
    }
    await baseline.end();
    await applyPendingMigrations(process.env.DATABASE_URL);
    step = await import("./x402PayeesStep");
    writer = drizzle(createPool(process.env.DATABASE_URL));
    await writer.insert(schema.users).values({ openId: "payees-operator", role: "admin" });
    const [operator] = await writer.select({ id: schema.users.id }).from(schema.users);
    for (const [id, protocol] of [["src-chain", "solana_8004"], ["src-catalogue", "a2a"]] as const) {
      await writer.insert(schema.ingestionSources).values({ id, sourceKey: id, label: id, protocol, rootUrl: "https://source.example", allowedHostname: "source.example", state: "active", createdByUserId: operator!.id });
    }
  });

  afterAll(async () => {
    await (writer as unknown as { $client: { end(): Promise<void> } } | undefined)?.$client.end();
    const admin = await createConnection(`${DB_URL}/mysql`);
    await admin.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
    await admin.end();
  });

  beforeEach(async () => {
    await writer.delete(schema.x402HostPayees);
    await writer.delete(schema.x402Hosts);
    await writer.delete(schema.agentDirectoryEntries);
    answers.clear();
    asked.length = 0;
    clock = Date.UTC(2026, 11, 16, 12);
    step.resetX402PayeesClock();
    logSpy?.mockRestore();
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  it("takes each host of the on-chain listings once, and none from a catalogue, a hidden entry or a suppressed host", async () => {
    await list("a.example");
    await list("a.example");
    await list(null);
    await list("catalogue.example", { sourceId: "src-catalogue", protocol: "a2a" });
    await list("hidden.example", { hidden: true });
    await list("api.agentrank.info");
    expect(await run()).toMatchObject({ state: "completed", hosts: 1, noneFound: 1 });
    expect(asked).toEqual(["https://a.example/.well-known/x402"]);
    expect(await run()).toEqual({ state: "nothing_due" });
  });

  it("pins the first resource that answers with terms, then asks only that one, once a day", async () => {
    await list("s.example");
    answers.set("https://s.example/.well-known/x402", ok(200, { resources: ["/free", "/pay", "/never-asked"] }));
    answers.set("https://s.example/free", ok(200));
    answers.set("https://s.example/pay", asks([BASE, A], ["solana:x", SOL]));
    expect(await run()).toMatchObject({ found: 1, newPayees: 2 });
    expect(asked).toEqual(["https://s.example/.well-known/x402", "https://s.example/free", "https://s.example/pay"]);
    expect((await hosts())["s.example"]).toMatchObject({ status: "found", resource: "https://s.example/pay", changesOften: false, attempts: 0 });
    clock += DAY - 1000;
    expect(await run()).toEqual({ state: "nothing_due" });
    asked.length = 0;
    clock += 1000;
    expect(await run()).toMatchObject({ watched: 1, newPayees: 0 });
    expect(asked).toEqual(["https://s.example/pay"]);
    for (const row of await payees()) expect(row.lastSeenAt.getTime() - row.firstSeenAt.getTime()).toBe(DAY);
  });

  it("gives a new payee a row with its own first day and leaves the old one's last day where it was", async () => {
    await seller("s.example", asks([BASE, A]));
    await run();
    clock += DAY;
    answers.set("https://s.example/pay", asks([BASE, B]));
    expect(await run()).toMatchObject({ watched: 1, newPayees: 1 });
    const start = clock - DAY;
    expect((await payees()).map(row => [row.payTo, row.firstSeenAt.getTime(), row.lastSeenAt.getTime()])).toEqual([[A, start, start], [B, clock, clock]]);
  });

  it("keeps two payees that differ by case alone apart", async () => {
    await seller("s.example", asks(["solana:x", SOL], ["solana:x", SOL.toLowerCase()]));
    expect(await run()).toMatchObject({ newPayees: 2 });
    expect(await payees()).toHaveLength(2);
  });

  it("tries a search that failed again after six hours, five times, then after thirty days", async () => {
    await list("down.example");
    answers.set("https://down.example/.well-known/x402", no("timeout"));
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect(await run(), String(attempt)).toMatchObject({ searchFailed: 1 });
      expect((await hosts())["down.example"]).toMatchObject({ status: "failed", attempts: attempt });
      clock += 6 * HOUR;
    }
    expect(await run()).toEqual({ state: "nothing_due" });
    clock += 30 * DAY;
    expect(await run()).toMatchObject({ searchFailed: 1 });
  });

  it("settles a host whose robots.txt says no, or whose file redirects, until thirty days have passed", async () => {
    await list("no.example");
    await list("moved.example");
    answers.set("https://no.example/.well-known/x402", no("robots_disallowed"));
    answers.set("https://moved.example/.well-known/x402", no("too_many_redirects"));
    expect(await run()).toMatchObject({ noneFound: 2, searchFailed: 0 });
    clock += 30 * DAY - 1000;
    expect(await run()).toEqual({ state: "nothing_due" });
    clock += 1000;
    expect(await run()).toMatchObject({ noneFound: 2 });
  });

  it("asks a pinned resource that fails once a day for seven days, then searches again, and keeps the old rows apart from the new resource's", async () => {
    await seller("s.example", asks([BASE, A]));
    await run();
    answers.set("https://s.example/pay", ok(500));
    for (let day = 1; day <= 6; day += 1) {
      clock += DAY;
      expect(await run(), String(day)).toMatchObject({ watchFailed: 1 });
    }
    expect((await hosts())["s.example"]).toMatchObject({ status: "found", attempts: 6 });
    clock += DAY;
    answers.set("https://s.example/.well-known/x402", ok(200, { resources: ["/v2/pay"] }));
    answers.set("https://s.example/v2/pay", asks([BASE, A]));
    expect(await run()).toMatchObject({ found: 1, newPayees: 1 });
    expect((await hosts())["s.example"]).toMatchObject({ resource: "https://s.example/v2/pay", attempts: 0 });
    expect(new Set((await payees()).map(row => row.resourceHash)).size).toBe(2);
  });

  it("stops adding payees at twenty a network and says the host changes often, for good", async () => {
    const many = Array.from({ length: 25 }, (_, index): [string, string] => [BASE, `0x${String(index).padStart(40, "0")}`]);
    await seller("s.example", asks(...many));
    expect(await run()).toMatchObject({ newPayees: 20 });
    clock += DAY;
    answers.set("https://s.example/pay", asks(many[0]!));
    await run();
    expect((await hosts())["s.example"]).toMatchObject({ changesOften: true });
    expect(await payees()).toHaveLength(20);
  });

  it("takes the watch before a search, at most the run's hosts, and writes nothing for a host the clock cut short", async () => {
    await seller("z.example", asks([BASE, A]));
    await run();
    clock += DAY;
    await list("a.example");
    await list("b.example");
    asked.length = 0;
    expect(await run({ maxHosts: 2 })).toMatchObject({ hosts: 2, watched: 1, noneFound: 1 });
    expect(asked).toEqual(["https://z.example/pay", "https://a.example/.well-known/x402"]);
    let now = clock;
    const slow = async (url: string) => {
      now += 50_000;
      return url.endsWith("x402") ? ok(200, { resources: ["/pay"] }) : asks([BASE, A]);
    };
    expect(await run({ fetch: slow, now: () => now })).toMatchObject({ hosts: 0, stoppedBy: "time" });
    expect((await hosts())["b.example"]).toBeUndefined();
  });

  it("waits for its interval, and does not start late in a tick", async () => {
    await list("a.example");
    expect(await run({ intervalMs: 30 * 60 * 1000 })).toMatchObject({ state: "completed" });
    await list("b.example");
    clock += 10 * 60 * 1000;
    expect(await run({ intervalMs: 30 * 60 * 1000 })).toEqual({ state: "idle" });
    expect(await step.runX402Payees({ fetch, intervalMs: 0, now: () => clock, tickStartedAt: clock - 10 * 60 * 1000 })).toEqual({ state: "too_late" });
  });
});
