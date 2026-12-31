// Staging 2026-12-03 M3: a 503 from /api/me/search (and a search pending for more than 10 s) showed "Search needs a
// connection" while the browser was online, and Enter while "Searching…" did nothing. The failure kinds
// (lib/api/errors.ts failureKindOf) and the palette's pure state decide what the palette says.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, failureKindOf } from "../errors";
import { PALETTE_SEARCH_FAILURE_COPY, SEARCH_TIMEOUT_MS, paletteRowsOf, paletteSearchStateOf, searchResultsStateOf } from "./search";

const err = (status: number, code: ConstructorParameters<typeof ApiError>[0]["code"]) => new ApiError({ status, code });

describe("failureKindOf", () => {
  it("offline only when the browser is offline or api() refused for it", () => {
    assert.equal(failureKindOf(err(503, "unavailable"), false), "offline");
    assert.equal(failureKindOf(err(0, "offline"), true), "offline");
    assert.equal(failureKindOf(new TypeError("Failed to fetch"), false), "offline");
  });

  it("a 5xx, a gateway page and a network error while online are the server's", () => {
    assert.equal(failureKindOf(err(503, "unavailable"), true), "server");
    assert.equal(failureKindOf(err(500, "internal"), true), "server");
    assert.equal(failureKindOf(err(502, "upstream_unavailable"), true), "server");
    assert.equal(failureKindOf(err(503, "maintenance"), true), "server");
    assert.equal(failureKindOf(err(0, "network"), true), "server");
  });

  it("timeout, rate limit, other and aborted", () => {
    assert.equal(failureKindOf(err(0, "timeout"), true), "timeout");
    assert.equal(failureKindOf(err(429, "rate_limited"), true), "rate_limited");
    assert.equal(failureKindOf(err(404, "not_found"), true), "other");
    assert.equal(failureKindOf(err(200, "contract_mismatch"), true), "other");
    assert.equal(failureKindOf(new Error("boom"), true), "other");
    assert.equal(failureKindOf(err(0, "aborted"), true), null);
  });
});

describe("paletteSearchStateOf", () => {
  const base = { searching: true, online: true, waiting: false, failure: null, hasRows: false } as const;

  it("none under two characters, offline while the browser is", () => {
    assert.equal(paletteSearchStateOf({ ...base, searching: false, failure: "server" }), "none");
    assert.equal(paletteSearchStateOf({ ...base, online: false }), "offline");
    assert.equal(paletteSearchStateOf({ ...base, online: false, waiting: true }), "offline");
  });

  it("a server error while online is `error`, never `offline` (the 503 of the staging pass)", () => {
    assert.equal(paletteSearchStateOf({ ...base, failure: "server" }), "error");
    assert.equal(paletteSearchStateOf({ ...base, failure: "timeout" }), "error");
    assert.equal(paletteSearchStateOf({ ...base, failure: "rate_limited" }), "error");
    assert.equal(paletteSearchStateOf({ ...base, failure: "offline" }), "offline");
  });

  it("waiting: loading without rows, the previous rows while the next answer loads (also during a Retry)", () => {
    assert.equal(paletteSearchStateOf({ ...base, waiting: true }), "loading");
    assert.equal(paletteSearchStateOf({ ...base, waiting: true, failure: "server" }), "loading");
    assert.equal(paletteSearchStateOf({ ...base, waiting: true, hasRows: true }), "rows");
    assert.equal(paletteSearchStateOf({ ...base, hasRows: true }), "rows");
    assert.equal(paletteSearchStateOf(base), "rows");
  });

  it("every error kind has copy that never talks about the connection, and a search gives up before api()'s 15 s", () => {
    for (const copy of Object.values(PALETTE_SEARCH_FAILURE_COPY)) assert.doesNotMatch(copy, /connection|offline/i);
    assert.ok(SEARCH_TIMEOUT_MS < 15_000);
  });
});

// regression: staging 2026-12-04 major 3 — results kept from the previous query (keepPreviousData) are never "current",
// so the palette never shows them as selectable rows of the typed query.
describe("searchResultsStateOf (fix-r2)", () => {
  const facts = (over: Partial<Parameters<typeof searchResultsStateOf>[0]> = {}) =>
    searchResultsStateOf({
      q: "anderssen",
      typedQ: "anderssen",
      data: [{ type: "legend", ref: "adolf-anderssen", title: "Adolf Anderssen", href: "/legends/adolf-anderssen" }] as never,
      isPending: false,
      isPlaceholderData: false,
      isSuccess: true,
      isError: false,
      isFetching: false,
      error: null,
      retry: () => undefined,
      searchNow: () => undefined,
      ...over,
    });
  it("the answer of the typed query is current", () => {
    const s = facts();
    assert.equal(s.current, true);
    assert.equal(s.loading, false);
  });
  it("the previous query's rows while the next loads are not current", () => {
    const s = facts({ isPlaceholderData: true, data: [{ type: "legend", ref: "garry-kasparov", title: "Garry Kasparov", href: "/legends/garry-kasparov" }] as never });
    assert.equal(s.current, false);
    assert.equal(s.loading, true);
  });
  it("typed ahead of the debounce: not current, loading", () => {
    const s = facts({ q: "kasparov", typedQ: "anderssen" });
    assert.equal(s.current, false);
    assert.equal(s.loading, true);
  });
  it("a failed search is not current", () => {
    assert.equal(facts({ isSuccess: false, isError: true, data: undefined }).current, false);
  });
  it("paletteSearchStateOf: no current rows while waiting → loading (a spinner, nothing to select)", () => {
    assert.equal(paletteSearchStateOf({ searching: true, online: true, waiting: true, failure: null, hasRows: false }), "loading");
  });
});


// fix-r5 F11 (staging 2026-12-16): five "vs Engine 800 · Game" rows could not be told apart.
describe("paletteRowsOf", () => {
  it("a game row's hint carries its result and day; other rows keep their type word; pages are the palette's own", () => {
    const rows = paletteRowsOf([
      { type: "game", ref: "cg1", title: "vs Engine 800", subtitle: "Won · 12 Nov 2026", href: "/review/cg1" },
      { type: "game", ref: "cg2", title: "vs Engine 800", subtitle: "Lost · 3 Dec 2026", href: "/review/cg2" },
      { type: "legend", ref: "paul-morphy", title: "Paul Morphy", subtitle: "Legend · 1837–1884", href: "/legends/paul-morphy" },
      { type: "page", ref: "train", title: "Train", subtitle: "Page", href: "/train" },
    ] as never);
    assert.deepEqual(rows.map((r) => r.hint), ["Game · Won · 12 Nov 2026", "Game · Lost · 3 Dec 2026", "Legend"]);
  });
});
