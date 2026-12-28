/**
 * What an x402 seller's own answers say about where it asks to be paid (docs/approvals/2026-12-16-x402-seller-payees.md). Pure: no request and no
 * database. Both inputs are written by strangers, so every walk is bounded and nothing but an address on the same host, a network and a payee
 * comes out.
 */

/** Where a seller may publish its list of paid resources. A habit, not a standard: the files have many shapes. */
export const X402_FILE_PATH = "/.well-known/x402";
/** The most resources of one host asked while looking for one that answers with payment terms. */
export const X402_MAX_CANDIDATES = 3;
/** The longest address kept, as the column holds it. */
export const X402_MAX_RESOURCE_CHARS = 1024;
const MAX_OPTIONS = 64;
const MAX_NODES = 2000;
const MAX_DEPTH = 6;

/** The keys of the file that hold its resources, and the keys of a resource that hold its address. */
const LIST_KEYS = ["resources", "endpoints", "items", "routes", "services"];
const ADDRESS_KEYS = ["resource", "url", "path", "endpoint", "route", "href"];
const METHOD_PREFIX = /^([A-Z]+)\s+(\S+)$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** An https address on `host` that a plain GET can ask for, or null. A template (`/a/{id}`, `/a/:id`) is no address, and the front page is not a resource. */
function resourceOn(host: string, raw: string): string | null {
  const prefixed = METHOD_PREFIX.exec(raw.trim());
  if (prefixed && prefixed[1] !== "GET") return null;
  const text = prefixed ? prefixed[2]! : raw.trim();
  if (!text.startsWith("https://") && !(text.startsWith("/") && !text.startsWith("//"))) return null;
  if (/[{}<>\s]/.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text, `https://${host}/`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== host || url.port !== "" || url.username !== "" || url.password !== "") return null;
  if (url.pathname === "/" || url.pathname === X402_FILE_PATH || /\/:/.test(url.pathname)) return null;
  url.hash = "";
  const address = url.toString();
  return address.length <= X402_MAX_RESOURCE_CHARS ? address : null;
}

/** The first addresses on `host` that its x402 file lists, at most `X402_MAX_CANDIDATES`, without those it says take another method than GET. */
export function x402Candidates(text: string, host: string): string[] {
  const file = parseJson(text);
  if (!isRecord(file)) return [];
  const found: string[] = [];
  let nodes = 0;
  const add = (raw: string) => {
    const address = resourceOn(host, raw);
    if (address !== null && !found.includes(address)) found.push(address);
  };
  const walk = (value: unknown, depth: number): void => {
    nodes += 1;
    if (nodes > MAX_NODES || depth > MAX_DEPTH || found.length >= X402_MAX_CANDIDATES) return;
    if (typeof value === "string") return add(value);
    if (Array.isArray(value)) {
      for (const item of value.slice(0, MAX_NODES)) walk(item, depth + 1);
      return;
    }
    if (!isRecord(value)) return;
    if (typeof value.method === "string" && value.method.toUpperCase() !== "GET") return;
    for (const key of ADDRESS_KEYS) if (value[key] !== undefined) walk(value[key], depth + 1);
    // A list may also be an object whose keys are the routes ("GET /quote": {...}), or that groups the resources by name.
    for (const [key, inner] of Object.entries(value).slice(0, MAX_NODES)) {
      if (ADDRESS_KEYS.includes(key)) continue;
      if (key.startsWith("/") || METHOD_PREFIX.test(key)) {
        if (!(isRecord(inner) && typeof inner.method === "string" && inner.method.toUpperCase() !== "GET")) walk(key, depth + 1);
      } else if (typeof inner === "object") walk(inner, depth + 1);
    }
  };
  for (const key of LIST_KEYS) if (typeof file[key] === "object") walk(file[key], 0);
  return found.slice(0, X402_MAX_CANDIDATES);
}

export type X402Payee = { network: string; payTo: string };

/** An EVM address is the same in any case and is kept in lower case. Any other is kept as written: two Solana addresses can differ by case alone. */
const canonicalPayee = (payTo: string) => (/^0x[0-9a-f]{40}$/i.test(payTo) ? payTo.toLowerCase() : payTo);

function payeesOf(required: unknown): X402Payee[] {
  if (!isRecord(required) || !Array.isArray(required.accepts)) return [];
  const payees = new Map<string, X402Payee>();
  for (const option of required.accepts.slice(0, MAX_OPTIONS)) {
    if (!isRecord(option) || typeof option.network !== "string" || typeof option.payTo !== "string") continue;
    if (!/^[\x21-\x7e]{1,100}$/.test(option.network) || !/^[\x21-\x7e]{1,128}$/.test(option.payTo)) continue;
    const payTo = canonicalPayee(option.payTo);
    payees.set(`${option.network} ${payTo}`, { network: option.network, payTo });
  }
  return Array.from(payees.values());
}

/**
 * The networks and payees of a 402: from the PAYMENT-REQUIRED header (x402 version 2, base64 JSON), or from the body when the header gives none
 * (version 1, and sellers that send both). Empty when neither can be read.
 */
export function x402Payees(answer: { status: number; headers: Record<string, string>; body: Buffer }): X402Payee[] {
  if (answer.status !== 402) return [];
  const header = answer.headers["payment-required"];
  const fromHeader = header ? payeesOf(parseJson(Buffer.from(header, "base64").toString("utf8"))) : [];
  return fromHeader.length > 0 ? fromHeader : payeesOf(parseJson(answer.body.toString("utf8")));
}
