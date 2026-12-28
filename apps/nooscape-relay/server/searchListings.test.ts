import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchRow } from "./db";
import { cachedSearchSet, isRealName, MAX_SAME_HOST, MAX_SAME_NAME, MAX_SAME_WALLET, nameStem, searchableIds, SEARCH_SET_CACHE_MS, SEARCH_SET_RETRY_MS } from "./searchListings";

/** Which acknowledged entries a search engine may index: the rule, and the cache in front of the read it needs. */
const row = (id: string, over: Partial<SearchRow> = {}): SearchRow => ({ id, displayName: `${id} desk`, registrant: `0x${id}`, locatorHost: `${id}.example`, fileRead: true, ...over });
const WORDS = ["amber", "birch", "cedar", "delta", "ember", "fjord", "grove"];
const ids = (rows: SearchRow[]) => Array.from(searchableIds(rows)).sort();

describe("a real name", () => {
  it("is not a placeholder, a registry's default, a number, an address, a UUID or a link", () => {
    for (const name of ["", "  ", "Agent #17614", "agent", "My Agent", "test agent 4", "Demo", "SAID agent 66f8bYf2", "8004 agent eDmbCB2use92", "Wallet Agent 6RRU", "4242", "ab", "0x0A4ED8f9D72", "4f0f3242-394e-4fef-84e9-fbb7569e253f", "https://example.com/a.png"]) {
      expect(isRealName(name), name).toBe(false);
    }
  });

  it("may start with the word agent, hold a number, or be in any script", () => {
    for (const name of ["AgentBadge", "Agent Funds", "Agent Desk API (deskfeed.dev)", "Testnet Explorer", "Demos Labs", "t0ll gate", "Penny FX Quote", "RugShield 402", "天気予報"]) {
      expect(isRealName(name), name).toBe(true);
    }
  });
});

describe("the part of a name a template's copies share", () => {
  it("drops addresses, words with a digit, and what stands before a separator", () => {
    expect(nameStem("Zyfai Rebalancer Agent for 0x0A4ED8f9D72")).toBe(nameStem("Zyfai Rebalancer Agent for 0x33239A7cE48"));
    expect(nameStem("Alpha Bridge 7085")).toBe("alpha bridge");
    expect(nameStem("Boise Gap Watch · bv7x strategy agent")).toBe(nameStem("Mountain View Early · bv7x strategy agent"));
  });

  it("keeps a name whose every word holds a digit", () => {
    expect(nameStem("t0ll")).toBe("t ll");
  });
});

describe("the entries let in", () => {
  it("need a wallet, a host and a registration file that was read", () => {
    expect(ids([row("amber"), row("birch", { fileRead: false }), row("cedar", { locatorHost: null }), row("delta", { registrant: null })])).toEqual(["amber"]);
  });

  it("stop at the limits for one name, one wallet and one host, and one more leaves all of them out", () => {
    const group = (size: number, over: (index: number) => Partial<SearchRow>) => ids(WORDS.slice(0, size).map((word, index) => row(word, over(index)))).length;
    const sameName = (index: number) => ({ displayName: `Lunar Dragon ${index}` });
    expect(group(MAX_SAME_NAME, sameName)).toBe(MAX_SAME_NAME);
    expect(group(MAX_SAME_NAME + 1, sameName)).toBe(0);
    expect(group(MAX_SAME_WALLET, () => ({ registrant: "0xone" }))).toBe(MAX_SAME_WALLET);
    expect(group(MAX_SAME_WALLET + 1, () => ({ registrant: "0xone" }))).toBe(0);
    expect(group(MAX_SAME_HOST, () => ({ locatorHost: "one.example" }))).toBe(MAX_SAME_HOST);
    expect(group(MAX_SAME_HOST + 1, () => ({ locatorHost: "one.example" }))).toBe(0);
  });

  it("are counted over every listed entry, the ones that cannot be let in included", () => {
    const unread = WORDS.slice(1, 5).map(word => row(word, { registrant: "0xamber", fileRead: false }));
    expect(ids([row("amber"), ...unread])).toEqual([]);
  });
});

describe("the set, as it is held", () => {
  afterEach(() => vi.restoreAllMocks());
  const make = () => {
    const state = { now: 1_000, reads: 0, fail: false, rows: [row("amber")] };
    const get = cachedSearchSet(
      async () => {
        state.reads += 1;
        if (state.fail) throw new Error("database down");
        return state.rows;
      },
      () => state.now
    );
    return { state, get };
  };

  it("is read once for requests that arrive together, and again after six hours without making a request wait", async () => {
    const { state, get } = make();
    await Promise.all([get(), get(), get()]);
    state.now += SEARCH_SET_CACHE_MS - 1;
    await get();
    expect(state.reads).toBe(1);
    state.now += 1;
    state.rows = [row("birch")];
    expect((await get()).has("amber")).toBe(true);
    await vi.waitFor(async () => expect((await get()).has("birch")).toBe(true));
    expect(state.reads).toBe(2);
  });

  it("is kept when a later read fails, which is tried again after a minute", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { state, get } = make();
    await get();
    state.fail = true;
    state.now += SEARCH_SET_CACHE_MS;
    expect((await get()).has("amber")).toBe(true);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    expect((await get()).has("amber")).toBe(true);
    expect(state.reads).toBe(2);
    state.now += SEARCH_SET_RETRY_MS;
    expect((await get()).has("amber")).toBe(true);
    expect(state.reads).toBe(3);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
  });

  it("throws when there has never been one, and does not ask again for a minute", async () => {
    const { state, get } = make();
    state.fail = true;
    await expect(get()).rejects.toThrow("database down");
    await expect(get()).rejects.toThrow("database down");
    expect(state.reads).toBe(1);
    state.fail = false;
    state.now += SEARCH_SET_RETRY_MS;
    expect((await get()).has("amber")).toBe(true);
  });
});
