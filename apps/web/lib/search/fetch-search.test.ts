// lib/search/fetch-search.ts (phase-11 plan §5.1, §5.2 S16): the paths match the registry, answers are memoised (the
// last 20), an abort rejects, a failed or malformed answer never yields rows.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { searchEndpoints } from "@repo/contracts/http/registry/search";
import { SEARCH_MEMO_MAX, SEARCH_PATHS, createSearchFetcher, parseSearchResults, searchUrl } from "./fetch-search";

const row = (title: string) => ({ type: "page", ref: title.toLowerCase(), title, subtitle: "", href: `/${title.toLowerCase()}` });

function fakeFetch(answer: (url: string) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return answer(String(input));
  }) as typeof fetch;
  return { impl, calls };
}

const ok = (rows: unknown[]) => new Response(JSON.stringify({ data: { results: rows } }), { status: 200 });

describe("fetch-search", () => {
  it("uses the registry's paths", () => {
    assert.equal(SEARCH_PATHS.public, searchEndpoints.public.path);
    assert.equal(SEARCH_PATHS.member, searchEndpoints.me.path);
    assert.equal(searchUrl("public", "kasparov", { limit: 4 }), "/api/search?q=kasparov&limit=4");
    assert.equal(searchUrl("member", "tal fan", { types: ["legend", "game"] }), "/api/me/search?q=tal+fan&types=legend%2Cgame");
  });

  it("memoises by the normalised query; the public path sends no cookies", async () => {
    const f = fakeFetch(() => ok([row("Pricing")]));
    const s = createSearchFetcher("public", f.impl);
    assert.deepEqual(await s.search("Pricing", { limit: 4 }), [row("Pricing")]);
    assert.deepEqual(await s.search("  pricing ", { limit: 4 }), [row("Pricing")]);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0]!.init?.credentials, "omit");
    assert.deepEqual(s.cached("PRICING", { limit: 4 }), [row("Pricing")]);
  });

  it(`keeps only the newest ${SEARCH_MEMO_MAX} answers`, async () => {
    const f = fakeFetch((url) => ok([row(new URL(url, "http://x").searchParams.get("q")!)]));
    const s = createSearchFetcher("public", f.impl);
    for (let i = 0; i <= SEARCH_MEMO_MAX; i++) await s.search(`q${i}`);
    assert.equal(s.cached("q0"), undefined, "the oldest answer is dropped");
    assert.ok(s.cached(`q${SEARCH_MEMO_MAX}`));
  });

  it("an abort rejects with an AbortError; a failed answer rejects and is not memoised", async () => {
    const f = fakeFetch(() => new Response("{}", { status: 500 }));
    const s = createSearchFetcher("member", f.impl);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(s.search("tal", { signal: controller.signal }), { name: "AbortError" });
    await assert.rejects(s.search("tal"), /search 500/);
    assert.equal(s.cached("tal"), undefined);
    assert.equal(f.calls.at(-1)!.init?.credentials, "same-origin");
  });

  it("parseSearchResults keeps only well-formed rows", () => {
    assert.deepEqual(parseSearchResults(null), []);
    assert.deepEqual(parseSearchResults({ data: { results: "x" } }), []);
    assert.deepEqual(parseSearchResults({ data: { results: [row("Blog"), { ...row("Bad"), type: "user" }, { ...row("Ext"), href: "https://x" }] } }), [row("Blog")]);
  });
});
