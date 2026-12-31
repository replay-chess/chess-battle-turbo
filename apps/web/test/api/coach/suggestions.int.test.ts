/**
 * CO-8 GET /api/coach/suggestions?scope=general on a real Postgres (phase-07 plan §4.3, §4.4, §5.5, §7.2, §8.7): the
 * palette's chips from the member's review-seed games (newest analysed game lost → "Why did I lose my last game?";
 * its opening → "Explain the Italian Game"; a BRILLIANT move in the last 7 days → "What was my best move this week?";
 * no P6 snapshot → no study chip), one statement; `private, no-cache` + a strong ETag, 304 with no body on a match and a
 * new tag when the chips change; never `max-age`; `[]` without an analysed game; the flag off → 404.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CoachSuggestions } from "@repo/contracts/http/coach";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { assertNoMaxAge, coachWorld, type Member } from "./coach-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const Ok = ok(CoachSuggestions);
/** Four days after the seed's CLEAN game (2026-11-08, a BRILLIANT 16.Qb8+) and three after G-01 (lost). */
const IN_WEEK = new Date("2026-11-12T12:00:00Z");
const AFTER_WEEK = new Date("2026-11-20T12:00:00Z");

describe("CO-8 suggestions (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = coachWorld(url ?? "");
  let owner: Member;

  before(async () => {
    await w.setup();
    owner = await w.member("sug-owner");
    await w.games(owner, ["GAME", "CLEAN", "UNANALYSED"]);
  });
  after(() => w.teardown());

  const get = (m: Member, init: Parameters<typeof w.call>[4] = {}) => w.call("suggestions", "GET", "/api/coach/suggestions", m, { query: { scope: "general" }, ...init });

  it("chips from the newest analysed game and the week's best move, one statement, private no-cache + strong ETag", async () => {
    const r = await get(owner, { now: IN_WEEK });
    assert.equal(r.res.status, 200);
    assert.equal(r.res.headers.get("cache-control"), "private, no-cache");
    assertNoMaxAge(r.res, "CO-8");
    const etag = r.res.headers.get("etag");
    assert.match(etag ?? "", /^"[^"]+"$/, "a strong ETag (no W/)");
    assert.equal(r.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 1);
    assert.deepEqual(Ok.parse(await r.json()).data.suggestions, [
      { key: "lost_last", label: "Why did I lose my last game?" },
      { key: "explain_opening", label: "Explain the Italian Game" },
      { key: "best_move_week", label: "What was my best move this week?" },
    ]);

    const again = await get(owner, { now: IN_WEEK, headers: { "if-none-match": etag! } });
    assert.equal(again.res.status, 304);
    assert.equal(await again.res.text(), "");
    assert.equal(again.res.headers.get("etag"), etag);
    assertNoMaxAge(again.res, "CO-8 304");

    const later = await get(owner, { now: AFTER_WEEK, headers: { "if-none-match": etag! } });
    assert.equal(later.res.status, 200, "the chips changed, so the tag did");
    assert.notEqual(later.res.headers.get("etag"), etag);
    assert.deepEqual(Ok.parse(await later.json()).data.suggestions.map((s) => s.key), ["lost_last", "explain_opening"]);
  });

  it("a member with no analysed game gets no chips; the flag off → 404", async () => {
    const fresh = await w.member("sug-fresh");
    await w.games(fresh, ["UNANALYSED"]);
    assert.deepEqual(Ok.parse(await (await get(fresh)).json()).data, { suggestions: [] });
    const off = await get(owner, { flags: "" });
    assert.equal(off.res.status, 404);
    assert.equal(ErrorEnvelope.parse(await off.json()).error.code, "not_found");
  });
});
