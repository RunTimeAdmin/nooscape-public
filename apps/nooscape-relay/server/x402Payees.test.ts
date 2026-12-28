import { describe, expect, it } from "vitest";
import { X402_MAX_RESOURCE_CHARS, x402Candidates, x402Payees } from "./x402Payees";

const HOST = "api.example.com";
const candidates = (file: unknown) => x402Candidates(JSON.stringify(file), HOST);
const at = (path: string) => `https://${HOST}${path}`;

describe("the paid addresses an x402 file lists", () => {
  it("are read from the shapes the files have: addresses, objects, routes as keys, and groups by name", () => {
    expect(candidates({ resources: [at("/a"), "/b", "GET /c"] })).toEqual([at("/a"), at("/b"), at("/c")]);
    expect(candidates({ endpoints: [{ url: at("/a"), description: "/not-an-address-key" }, { path: "/b", method: "get" }] })).toEqual([at("/a"), at("/b")]);
    expect(candidates({ routes: { "GET /a": { price: "0.01" }, "/b": {} } })).toEqual([at("/a"), at("/b")]);
    expect(candidates({ services: { quotes: { resource: at("/a?x=1") } } })).toEqual([at("/a?x=1")]);
    expect(candidates({ items: [{ resource: { url: at("/a") } }] })).toEqual([at("/a")]);
  });

  it("are at most three, each once, without a fragment", () => {
    expect(candidates({ resources: ["/a", "/a#x", "/b", "/c", "/d"] })).toEqual([at("/a"), at("/b"), at("/c")]);
  });

  it("leave out what a plain GET on this host cannot ask for", () => {
    expect(
      candidates({
        resources: [
          "https://other.example/a", "//other.example/a", "http://api.example.com/a", "https://api.example.com:8443/a", "https://u:p@api.example.com/a",
          "https://api.example.com.evil.example/a", "/", "/.well-known/x402", "/a/{id}", "/a/:id", "POST /a", "a word", "ftp://x", `/${"a".repeat(X402_MAX_RESOURCE_CHARS)}`,
          { url: "/post", method: "POST" },
        ],
        routes: { "POST /b": {}, "/c": { method: "POST" } },
      })
    ).toEqual([]);
  });

  it("are none for a file that is not a JSON object, and a hostile file ends the walk", () => {
    for (const text of ["", "<html>", "[]", "null", '"/a"', '{"resources":null}', '{"resources":5}']) expect(x402Candidates(text, HOST), text).toEqual([]);
    expect(x402Candidates(`{"resources":${"[".repeat(5000)}"/a"${"]".repeat(5000)}}`, HOST)).toEqual([]);
    expect(candidates({ resources: [...Array.from({ length: 5000 }, () => ({})), "/late"] })).toEqual([]);
  });
});

const EVM = "0xAbCdEf0000000000000000000000000000000001";
const SOL = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const terms = (...accepts: unknown[]) => JSON.stringify({ x402Version: 2, accepts });
const answer = (over: { status?: number; header?: string; body?: string }) => ({
  status: over.status ?? 402,
  headers: (over.header === undefined ? {} : { "payment-required": Buffer.from(over.header).toString("base64") }) as Record<string, string>,
  body: Buffer.from(over.body ?? "{}"),
});

describe("the payees of a 402", () => {
  it("come from the header, or from the body when the header gives none", () => {
    const option = { network: "eip155:8453", payTo: EVM, amount: "1" };
    const payee = { network: "eip155:8453", payTo: EVM.toLowerCase() };
    expect(x402Payees(answer({ header: terms(option), body: terms({ network: "base", payTo: "other" }) }))).toEqual([payee]);
    expect(x402Payees(answer({ body: terms(option) }))).toEqual([payee]);
    expect(x402Payees(answer({ header: "not json", body: terms(option) }))).toEqual([payee]);
  });

  it("keep the case of an address that is not EVM, and count one payee once a network", () => {
    expect(x402Payees(answer({ body: terms({ network: "solana:x", payTo: SOL }, { network: "solana:x", payTo: SOL }, { network: "solana:x", payTo: SOL.toLowerCase() }) }))).toEqual([
      { network: "solana:x", payTo: SOL },
      { network: "solana:x", payTo: SOL.toLowerCase() },
    ]);
  });

  it("are none for another status, terms that cannot be read, or an option with no usable network or payee", () => {
    const option = { network: "eip155:8453", payTo: EVM };
    expect(x402Payees(answer({ status: 200, body: terms(option) }))).toEqual([]);
    expect(x402Payees(answer({ body: "<html>" }))).toEqual([]);
    expect(x402Payees(answer({ body: terms(null, {}, { ...option, payTo: "" }, { ...option, payTo: 5 }, { ...option, payTo: "a b" }, { ...option, network: "x".repeat(101) }, { ...option, payTo: "x".repeat(129) }) }))).toEqual([]);
  });
});
