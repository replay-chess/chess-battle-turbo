// Staging 2026-12-03 M3: a 503 from /api/me/search (and a search pending for more than 10 s) showed "Search needs a
// connection" while the browser was online, and Enter while "Searching…" did nothing. The failure kinds
// (lib/api/errors.ts failureKindOf) and the palette's pure state decide what the palette says.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, failureKindOf } from "../errors";
import { PALETTE_SEARCH_FAILURE_COPY, SEARCH_TIMEOUT_MS, paletteSearchStateOf } from "./search";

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
