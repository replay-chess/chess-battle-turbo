// The profile DAL's pure parts (phase-10 plan §8.7, §8.9, §8.14, §7.3 PLY-3 / P10-2) and the presign helper (D11):
// assembly from rows, milestones, strengths, the h2h line, the public games filter, the Seven Tag Roster, the profile
// filters of G1, and the shape of a presigned PUT. The SQL runs against Postgres in test/api/*.int.test.ts.
import "../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyBlocksChanged, blocksChangedOf } from "@/lib/realtime/handlers/blocks";
import { profileUpdatedFields, staleProfileKeys } from "@/lib/realtime/handlers/profile";
import { presignPut, objectUrl } from "@/lib/r2/presign";
import { withProfileFilters } from "@/lib/services/analysis/archive";
import { qk } from "@/lib/api/keys";

// Server-only modules load after the stub is registered (a static import would resolve before it runs).
const { withSevenTagRoster } = await import("@/lib/services/profile");
const { cardOf, defaultPoolOf, h2hSummary, milestonesOf, playerSearchSql, publicAvatar, publicGamesFilter, searchHeadline, shownDisplayName, strengthsOf } = await import("./players");

const NOW = new Date("2026-12-02T12:00:00Z");

describe("profile DAL (pure)", () => {
  it("shown name and avatar: displayName, else the account name (cut to 24); only user-owned http(s) avatars", () => {
    assert.equal(shownDisplayName({ displayName: "Knight Owl", name: "Clerk Name", username: "ko" }), "Knight Owl");
    assert.equal(shownDisplayName({ displayName: null, name: "A very long account name indeed here", username: "ko" }), "A very long account name");
    assert.equal(shownDisplayName({ displayName: null, name: "", username: "ko_1" }), "ko_1");
    assert.equal(publicAvatar({ avatarUrl: "https://media.test/avatars/x.webp" }), "https://media.test/avatars/x.webp");
    assert.equal(publicAvatar({ avatarUrl: null }), null);
    assert.equal(publicAvatar({ avatarUrl: "javascript:alert(1)" }), null);
    assert.deepEqual(cardOf({ username: "knight_owl", displayName: "Knight Owl", name: "x", avatarUrl: null }, null), {
      username: "knight_owl",
      displayName: "Knight Owl",
      initials: "KO",
      avatarUrl: null,
      headline: null,
    });
  });

  it("the default pool is the one with the most rated games in the window (ties blitz > rapid > bullet), else blitz", () => {
    const row = (pool: string) => ({ pool, endedAt: NOW, ratingBefore: 1500, ratingAfter: 1510 });
    assert.equal(defaultPoolOf([row("RAPID"), row("RAPID"), row("BLITZ")]), "rapid");
    assert.equal(defaultPoolOf([row("RAPID"), row("BLITZ")]), "blitz");
    assert.equal(defaultPoolOf([]), "blitz");
  });

  it("milestones: achieved newest first, then open goals by progress; no rows → the catalogue's first goals", () => {
    const at = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
    const rows = [
      { kind: "RATING_PEAK", key: "blitz", title: "Peak", detail: null, fen: null, href: null, progress: 1, target: 1, achievedAt: at(1) },
      { kind: "FIRST_REVIEW", key: "", title: "First", detail: null, fen: null, href: null, progress: 1, target: 1, achievedAt: at(9) },
      { kind: "REVIEWS_100", key: "", title: "100", detail: null, fen: null, href: null, progress: 12, target: 100, achievedAt: null },
      { kind: "STREAK_7", key: "", title: "7 days", detail: null, fen: null, href: null, progress: 6, target: 7, achievedAt: null },
    ];
    const m = milestonesOf(rows, NOW);
    assert.deepEqual(m.achieved.map((x) => x.kind), ["RATING_PEAK", "FIRST_REVIEW"]);
    assert.deepEqual(m.next.map((x) => x.kind), ["STREAK_7", "REVIEWS_100"], "closest to done first");
    // verify-1 UI 10: a row without a game position shows its kind's decorative position, never a blank square.
    assert.ok([...m.achieved, ...m.next].every((x) => typeof x.fen === "string" && x.fen.split(" ").length === 6));
    const fresh = milestonesOf([], NOW);
    assert.equal(fresh.achieved.length, 0);
    assert.ok(fresh.next.length > 0 && fresh.next.every((x) => x.achievedAt === null && x.progress === 0));
  });

  it("strengths come only from a READY snapshot with rows", () => {
    assert.equal(strengthsOf(null), null);
    assert.equal(strengthsOf({ status: "COMPUTING", metrics: {} }), null);
    assert.equal(strengthsOf({ status: "READY", metrics: { v: 99 } }), null, "an unreadable document reads as no profile");
  });

  it("the h2h line names the day, the result and the position or opening", () => {
    const base = { ref: "cg", result: "WIN", openingName: "Philidor Defense", positionTitle: null };
    assert.equal(h2hSummary({ ...base, endedAt: "2026-12-02T08:00:00Z" }, NOW), "Last game today: you won the Philidor Defense");
    assert.equal(h2hSummary({ ...base, result: "LOSS", positionTitle: "Opera Game position", endedAt: "2026-12-01T08:00:00Z" }, NOW), "Last game yesterday: you lost the Opera Game position");
    assert.equal(h2hSummary({ ...base, result: "DRAW", openingName: null, endedAt: "2026-11-20T08:00:00Z" }, NOW), "Last game Nov 20: you drew");
  });

  it("PLY-3's filter is Replay only, with the result, pool, legend and search", () => {
    assert.deepEqual(publicGamesFilter({ result: "win", pool: "rapid", legend: true, q: "sicilian" }), {
      source: "replay",
      result: ["win"],
      tc: ["rapid"],
      legend: true,
      q: "sicilian",
    });
    assert.deepEqual(publicGamesFilter({ pool: "daily" }), { source: "replay" }, "daily has no archive time-class filter");
  });

  it("player search escapes LIKE wildcards and keys on the lower-cased handle; PLY-8 adds the block filter", () => {
    const pub = playerSearchSql("@Ab_%", 5, null, NOW);
    assert.ok(pub.values.includes("ab\\_\\%%"));
    assert.doesNotMatch(pub.text, /user_blocks/);
    assert.match(playerSearchSql("ab", 5, 7n, NOW).text, /NOT EXISTS \(SELECT 1 FROM user_blocks b WHERE b."blockerId" = u.id/);
  });

  // verify-1 UI 8: a suggestion row showed the pool with the most games of all time (BULLET 871) while the profile's
  // header showed the 90-day headline (BLITZ 1032?). The row now applies the header's rule to the same facts.
  it("search headline = the public profile's headline: the 90-day rated pool first, not the most-played pool", () => {
    const ratings = [
      { pool: "BULLET", rating: 871, games: 40, peak: null, peakAt: null },
      { pool: "BLITZ", rating: 1032, games: 6, peak: null, peakAt: null },
    ];
    assert.deepEqual(searchHeadline({ ratings, rated: { BLITZ: 6 }, linked: [] }), { label: "Blitz", rating: 1032 });
    assert.deepEqual(searchHeadline({ ratings, rated: { BULLET: 3, BLITZ: 6 }, linked: [] }), { label: "Blitz", rating: 1032 });
    assert.deepEqual(searchHeadline({ ratings: [], rated: {}, linked: [] }), null);
    assert.match(playerSearchSql("ab", 5, null, NOW).text, /gp.source = 'REPLAY'::"GameSource"/);
  });

  it("G1's profile filters: source chips (all = none) and legend", () => {
    assert.deepEqual(withProfileFilters({}, "lichess,replay", true), { srcs: ["lichess", "replay"], legend: true });
    assert.deepEqual(withProfileFilters({}, "replay,chesscom,lichess", false), {});
    assert.deepEqual(withProfileFilters({}, "nope", false), {});
    assert.deepEqual(withProfileFilters({ q: "x" }, undefined, false), { q: "x" });
  });
});

describe("PGN export: the Seven Tag Roster", () => {
  it("adds missing roster tags in order and keeps the others after them", () => {
    const pgn = '[Event "Replay Chess · Online game"]\n[Site "https://playchess.tech/game/cx"]\n[Date "2026.12.01"]\n[White "A"]\n[Black "B"]\n[Result "1-0"]\n[TimeControl "300+3"]\n\n1. e4 e5 1-0';
    const out = withSevenTagRoster(pgn);
    assert.equal(
      out.split("\n\n")[0],
      '[Event "Replay Chess · Online game"]\n[Site "https://playchess.tech/game/cx"]\n[Date "2026.12.01"]\n[Round "-"]\n[White "A"]\n[Black "B"]\n[Result "1-0"]\n[TimeControl "300+3"]',
    );
    assert.equal(out.split("\n\n")[1], "1. e4 e5 1-0");
    assert.equal(withSevenTagRoster(out), out, "idempotent");
  });
});

describe("realtime: profile:updated and blocks:changed", () => {
  it("frames are validated; a malformed one is ignored", () => {
    assert.deepEqual(profileUpdatedFields({ v: 1, fields: ["avatar"], useq: 3 }), ["avatar"]);
    assert.equal(profileUpdatedFields({ v: 2, fields: ["avatar"] }), null);
    assert.equal(profileUpdatedFields({ v: 1, fields: [] }), null);
    assert.deepEqual(blocksChangedOf({ v: 1, username: "martin_k", blocked: true }), { username: "martin_k", blocked: true });
    assert.equal(blocksChangedOf({ v: 1, username: "", blocked: true }), null);
    assert.deepEqual(staleProfileKeys("Knight_Owl"), [qk.me(), qk.profile.mine(), qk.players.public("knight_owl"), qk.mine.all()]);
  });

  it("blocks:changed patches the viewer bits in place and marks them stale", () => {
    const data = new Map<string, unknown>([[JSON.stringify(qk.players.viewer("martin_k")), { blocked: false, canChallenge: true, access: "full" }]]);
    const invalidated: unknown[] = [];
    const qc = {
      setQueryData: (key: readonly unknown[], fn: (prev: unknown) => unknown) => {
        const k = JSON.stringify(key);
        data.set(k, fn(data.get(k)));
      },
      invalidateQueries: async (f: { queryKey: readonly unknown[] }) => {
        invalidated.push(f.queryKey);
      },
    };
    applyBlocksChanged(qc as never, { username: "Martin_K", blocked: true });
    assert.deepEqual(data.get(JSON.stringify(qk.players.viewer("martin_k"))), { blocked: true, canChallenge: false, access: "full" });
    assert.deepEqual(invalidated, [qk.players.viewer("Martin_K")]);
  });
});

describe("R2 presign (aws4fetch)", () => {
  it("signs content-type and content-length into a query-signed PUT that expires", async () => {
    const r2 = { accessKeyId: "AKID", secretAccessKey: "secret", endpoint: "https://acct.r2.cloudflarestorage.com" };
    const put = await presignPut(r2, { bucket: "media", key: "avatars/cabc/x.webp", contentType: "image/webp", bytes: 1234, expiresSec: 300, now: NOW });
    const u = new URL(put.url);
    assert.equal(u.origin + u.pathname, "https://acct.r2.cloudflarestorage.com/media/avatars/cabc/x.webp");
    assert.equal(u.searchParams.get("X-Amz-Expires"), "300");
    assert.equal(u.searchParams.get("X-Amz-SignedHeaders"), "content-length;content-type;host");
    assert.equal(u.searchParams.get("X-Amz-Date"), "20261202T120000Z");
    assert.match(u.searchParams.get("X-Amz-Signature") ?? "", /^[0-9a-f]{64}$/);
    assert.deepEqual(put.headers, { "content-length": "1234", "content-type": "image/webp" });
    assert.equal(put.expiresAt.toISOString(), "2026-12-02T12:05:00.000Z");
    await assert.rejects(() => presignPut(r2, { bucket: "media", key: "k", contentType: "image/webp", bytes: 0, expiresSec: 300, now: NOW }), RangeError);
    assert.throws(() => objectUrl(r2, "media", "../etc/passwd"), RangeError);
  });
});
