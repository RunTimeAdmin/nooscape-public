import { createConnection, type Connection } from "mysql2/promise";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyPendingMigrations, collectMigrationFiles, splitMigrationStatements } from "./dbMigrations";

/**
 * Database-backed test of migration 0062, the Robinhood Chain ratings walk scheduled flip.
 * It runs against a throwaway local MySQL schema built with the project's own
 * boot-time migration runner, and the whole file skips when no database is
 * reachable so the standard no-DB gate stays green. The flip is a guarded UPDATE,
 * so the guards are what is tested: it must change exactly one healthy,
 * manual-only ratings source whose walk has gone forward, and nothing else.
 */
const TEST_DB = "nooscape_rh_ratings_flip_test";
const BASE_URL = process.env.GATE_TEST_DATABASE_URL ?? "mysql://root:nooscape@127.0.0.1:3307";

const dbReachable = await (async () => {
  try {
    const probe = await createConnection(`${BASE_URL}/mysql`);
    await probe.end();
    return true;
  } catch {
    return false;
  }
})();

const RATINGS_KEY = "robinhood-erc8004-reputation-registry";
const FORWARD = `fw:88073111#0x${"9b".repeat(32)}`;

describe.skipIf(!dbReachable)("migration 0062: Robinhood Chain ratings walk scheduled flip", { timeout: 60_000 }, () => {
  let conn: Connection;
  let flipStatements: string[];
  let userId: number;

  beforeAll(async () => {
    const admin = await createConnection(`${BASE_URL}/mysql`);
    await admin.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
    await admin.query(`CREATE DATABASE \`${TEST_DB}\``);
    await admin.end();
    const url = `${BASE_URL}/${TEST_DB}`;
    conn = await createConnection(url);

    // Versions 0000-0014 are applied by hand in production; replay them here as the gate test does.
    const files = await collectMigrationFiles("drizzle");
    for (const file of files.filter(f => f.version <= 14)) {
      for (const statement of splitMigrationStatements(await readFile(file.file, "utf8"))) await conn.query(statement);
    }
    // The runner applies everything above the baseline, including 0018 (the reputation protocol) and 0062 (a no-op: no rows yet).
    const applied = await applyPendingMigrations(url, "drizzle");
    expect(applied.some(name => name.startsWith("0062_"))).toBe(true);

    const flip = files.find(f => f.version === 62);
    expect(flip).toBeDefined();
    flipStatements = splitMigrationStatements(await readFile(flip!.file, "utf8"));
    expect(flipStatements).toHaveLength(1);

    await conn.query("INSERT INTO users (openId, name, role) VALUES ('flip-test', 'flip', 'admin')");
    const [[user]] = (await conn.query("SELECT id FROM users WHERE openId = 'flip-test'")) as unknown as [[{ id: number }]];
    userId = user.id;
  });

  afterAll(async () => {
    await conn?.end();
    const admin = await createConnection(`${BASE_URL}/mysql`);
    await admin.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
    await admin.end();
  });

  beforeEach(async () => {
    await conn.query("DELETE FROM ingestion_sources");
  });

  type Overrides = Partial<{
    sourceKey: string;
    protocol: string;
    state: string;
    executionPolicy: string;
    scheduleMinutes: number;
    cursor: string | null;
    lastSuccessfulAt: string | null;
    failureCount: number;
    nextRunAt: string | null;
  }>;

  // The seeded row is production's on 2026-11-26 after the attended Fill ratings run: a daily cadence that never ran on its own, so a test
  // that expects 60 shows the flip wrote it.
  async function seed(id: string, overrides: Overrides = {}) {
    const row = {
      sourceKey: RATINGS_KEY,
      protocol: "erc8004_reputation",
      state: "active",
      executionPolicy: "manual_only",
      scheduleMinutes: 1440,
      cursor: FORWARD,
      lastSuccessfulAt: "2026-11-26 00:01:57",
      failureCount: 0,
      nextRunAt: "2026-11-27 00:01:57",
      ...overrides,
    };
    await conn.query(
      "INSERT INTO ingestion_sources (id, sourceKey, label, protocol, rootUrl, allowedHostname, state, executionPolicy, scheduleMinutes, `cursor`, nextRunAt, lastSuccessfulAt, failureCount, createdByUserId) VALUES (?, ?, 'test', ?, 'https://rpc.example', 'rpc.example', ?, ?, ?, ?, ?, ?, ?, ?)",
      [id, row.sourceKey, row.protocol, row.state, row.executionPolicy, row.scheduleMinutes, row.cursor, row.nextRunAt, row.lastSuccessfulAt, row.failureCount, userId]
    );
  }

  async function runFlip() {
    for (const statement of flipStatements) await conn.query(statement);
  }

  async function read(id: string) {
    const [[row]] = (await conn.query(
      "SELECT executionPolicy, scheduleMinutes, `cursor`, state, failureCount, TIMESTAMPDIFF(SECOND, nextRunAt, NOW()) AS secondsSinceNextRun FROM ingestion_sources WHERE id = ?",
      [id]
    )) as unknown as [[{ executionPolicy: string; scheduleMinutes: number; cursor: string | null; state: string; failureCount: number; secondsSinceNextRun: number }]];
    return row;
  }

  it("flips a healthy, manual-only ratings source whose walk has gone forward to an hourly schedule, due now", async () => {
    await seed("rh-ok");
    await runFlip();
    const row = await read("rh-ok");
    expect(row.executionPolicy).toBe("scheduled");
    expect(row.scheduleMinutes).toBe(60);
    // nextRunAt was set to NOW(): it is within a few seconds of the check, not a day away.
    expect(Math.abs(row.secondsSinceNextRun)).toBeLessThan(30);
    // The cursor, the state, and the failure count are not touched.
    expect(row.cursor).toBe(FORWARD);
    expect(row.state).toBe("active");
    expect(row.failureCount).toBe(0);
  });

  it("makes the source due now whatever time zone the session runs in", async () => {
    // nextRunAt is a TIMESTAMP: NOW() is right in any session, UTC_TIMESTAMP() only in a UTC one (see migration 0031).
    await conn.query("SET time_zone = '-05:00'");
    try {
      await seed("rh-zone");
      await runFlip();
      expect(Math.abs((await read("rh-zone")).secondsSinceNextRun)).toBeLessThan(30);
    } finally {
      await conn.query("SET time_zone = SYSTEM");
    }
  });

  it("is a no-op the second time (re-running after a crash or reboot is safe)", async () => {
    await seed("rh-twice");
    await runFlip();
    await conn.query("UPDATE ingestion_sources SET nextRunAt = '2030-01-01 00:00:00' WHERE id = 'rh-twice'");
    await runFlip();
    const [[row]] = (await conn.query("SELECT nextRunAt FROM ingestion_sources WHERE id = 'rh-twice'")) as unknown as [[{ nextRunAt: Date }]];
    expect(new Date(row.nextRunAt).getUTCFullYear()).toBe(2030);
  });

  it("never hands over a walk that has not gone forward: no cursor, the backward leg, rb:done, or a foreign position", async () => {
    for (const cursor of [null, "rb:12058837", "rb:done", "ac:12345"]) {
      await conn.query("DELETE FROM ingestion_sources");
      await seed("rh-not-forward", { cursor });
      await runFlip();
      expect((await read("rh-not-forward")).executionPolicy, String(cursor)).toBe("manual_only");
    }
  });

  it("leaves a paused, rejected, or in-review source alone", async () => {
    for (const state of ["paused", "rejected", "review"]) {
      await conn.query("DELETE FROM ingestion_sources");
      await seed(`rh-${state}`, { state });
      await runFlip();
      expect((await read(`rh-${state}`)).executionPolicy).toBe("manual_only");
    }
  });

  it("leaves a source with a recorded failure, or no recorded success, alone", async () => {
    await seed("rh-failed", { failureCount: 1 });
    await runFlip();
    expect((await read("rh-failed")).executionPolicy).toBe("manual_only");
    await conn.query("DELETE FROM ingestion_sources");
    await seed("rh-never-succeeded", { lastSuccessfulAt: null });
    await runFlip();
    expect((await read("rh-never-succeeded")).executionPolicy).toBe("manual_only");
  });

  it("does not overwrite an operator's cadence on an already-scheduled source", async () => {
    await seed("rh-tuned", { executionPolicy: "scheduled", scheduleMinutes: 720 });
    await runFlip();
    const row = await read("rh-tuned");
    expect(row.executionPolicy).toBe("scheduled");
    expect(row.scheduleMinutes).toBe(720);
  });

  it("names no protocol, as the flips before it", () => {
    // flipStatements holds the statement without the comments.
    expect(flipStatements.join("\n")).not.toMatch(/protocol|erc8004_/i);
  });

  it("touches no other source, the Robinhood identity walk with its own forward cursor included", async () => {
    await seed("rh-ok");
    await seed("rh-identity", { sourceKey: "robinhood-erc8004-identity-registry", protocol: "erc8004", cursor: `fw:123389550#0x${"aa".repeat(32)}` });
    await seed("other-ratings-key", { sourceKey: "robinhood-erc8004-reputation-registry-2" });
    await seed("other-bsc", { sourceKey: "bsc-erc8004-identity-registry", protocol: "erc8004_bsc", cursor: "bsc:48400000" });
    await runFlip();
    expect((await read("rh-ok")).executionPolicy).toBe("scheduled");
    for (const id of ["rh-identity", "other-ratings-key", "other-bsc"]) {
      const row = await read(id);
      expect(row.executionPolicy, id).toBe("manual_only");
      expect(row.scheduleMinutes, id).toBe(1440);
    }
  });
});

describe("the live check once the ratings walk is on the scheduler", () => {
  it("expects the ratings walk to have succeeded within 6 hours, the same in the live check and on the status page", async () => {
    const script = await readFile(new URL("../scripts/verify-live.mjs", import.meta.url), "utf8");
    expect(script).toMatch(/^\s*erc8004_reputation:\s*6,/m);
    const status = await readFile(new URL("../client/src/lib/statusModel.ts", import.meta.url), "utf8");
    expect(status).toMatch(/^\s*erc8004_reputation:\s*6,/m);
  });
});
