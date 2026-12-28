import { agentDirectorySearchRows, type SearchRow } from "./db";

/**
 * Which acknowledged directory entries a search engine is invited to index. Most entries are thin pages that say what a source
 * listed, so they carry `noindex` and stay out of the sitemap. A few hundred name a project somebody may look up, and those are
 * let in. The page head (server/routeHead.ts) and the sitemap (server/sitemap.ts) both read this one set, so a page in the
 * sitemap never asks to be left out.
 *
 * An entry is let in when all of these hold:
 *  - its name is a name: not "Agent #12", a registry's default, a bare address, a UUID or a link;
 *  - at most three listed entries carry that name once numbers and addresses are taken out, so a template's copies stay out;
 *  - the wallet that registered it holds at most three listed entries;
 *  - its registration file was read, and sits on a host that at most five listed entries use.
 *
 * It is a rule about pages, not agents: it says nothing about whether an agent works, and the page still says "acknowledged".
 * The counts and the reasoning are in docs/search-listings-2026-12-15.md.
 */
export const MAX_SAME_NAME = 3;
export const MAX_SAME_WALLET = 3;
export const MAX_SAME_HOST = 5;
const MIN_NAME_LETTERS = 3;

// Built from strings, because the TypeScript target refuses the `u` flag on a literal.
const DEFAULT_NAME = new RegExp("^(?:(?:said|8004|wallet) agent\\b|(?:agent|my agent|my|test|demo|sample|example)(?: agent)?[^\\p{L}]*$)", "iu");
const NOT_LETTERS = new RegExp("[^\\p{L}]+", "gu");
const ADDRESS_OR_LINK = /^(?:0x[0-9a-f]+|[1-9A-HJ-NP-Za-km-z]{32,44}$|[0-9a-f]{8}-[0-9a-f]{4}-|https?:)/i;
/** "Boise Gap Watch · bv7x strategy agent": what follows the separator is the template the copies share. */
const TEMPLATE_SEPARATOR = /\s[\u00b7|\u2013\u2014]\s/;

const letters = (text: string) => text.replace(NOT_LETTERS, " ").trim().toLowerCase();

/** The part of a name that a template's copies share: addresses and every word with a digit in it are dropped. */
export function nameStem(name: string): string {
  const shared = name.split(TEMPLATE_SEPARATOR).at(-1)!.replace(/\b0x[0-9a-f]+/gi, "");
  const withoutNumbers = shared.replace(/\S*\d\S*/g, "");
  return letters(letters(withoutNumbers) ? withoutNumbers : shared);
}

export function isRealName(raw: string): boolean {
  const name = raw.trim();
  return nameStem(name).length >= MIN_NAME_LETTERS && !DEFAULT_NAME.test(name) && !ADDRESS_OR_LINK.test(name);
}

const countBy = (values: ReadonlyArray<string | null>) => {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
};

/** The ids let in, given every listed entry (the counts are over all of them). */
export function searchableIds(rows: readonly SearchRow[]): Set<string> {
  const stems = rows.map(row => nameStem(row.displayName));
  const names = countBy(stems);
  const wallets = countBy(rows.map(row => row.registrant));
  const hosts = countBy(rows.map(row => row.locatorHost));
  const ids = new Set<string>();
  rows.forEach((row, index) => {
    if (!row.fileRead || !row.registrant || !row.locatorHost) return;
    if (wallets.get(row.registrant)! > MAX_SAME_WALLET || hosts.get(row.locatorHost)! > MAX_SAME_HOST) return;
    if (!isRealName(row.displayName) || names.get(stems[index]!)! > MAX_SAME_NAME) return;
    ids.add(row.id);
  });
  return ids;
}

/** The read walks every listed entry (about 2 seconds on production), so it is made four times a day at most. */
export const SEARCH_SET_CACHE_MS = 6 * 60 * 60 * 1000;
export const SEARCH_SET_RETRY_MS = 60 * 1000;

/**
 * The set, held for six hours. Once there is one, a request never waits: an old set is served while the next is read, and kept if
 * that read fails. Before the first one a failed read throws, because the server cannot tell which pages are let in, and is not
 * tried again for a minute.
 */
export function cachedSearchSet(read: () => Promise<readonly SearchRow[]>, now: () => number = Date.now): () => Promise<ReadonlySet<string>> {
  let held: { ids: ReadonlySet<string>; until: number } | null = null;
  let failed: { error: unknown; until: number } | null = null;
  let reading: Promise<ReadonlySet<string>> | null = null;
  const refresh = () =>
    (reading ??= read()
      .then(rows => {
        const ids = searchableIds(rows);
        held = { ids, until: now() + SEARCH_SET_CACHE_MS };
        failed = null;
        return ids as ReadonlySet<string>;
      })
      .catch(error => {
        failed = { error, until: now() + SEARCH_SET_RETRY_MS };
        throw error;
      })
      .finally(() => {
        reading = null;
      }));
  return async () => {
    if (held && held.until > now()) return held.ids;
    const waiting = failed !== null && failed.until > now();
    if (held) {
      if (!waiting) refresh().catch(() => console.warn("[SearchListings] The set could not be read again; keeping the last one."));
      return held.ids;
    }
    if (waiting) throw failed!.error;
    return refresh();
  };
}

/** The one set the page heads and the sitemap share. */
export const searchListings = cachedSearchSet(() => agentDirectorySearchRows());
