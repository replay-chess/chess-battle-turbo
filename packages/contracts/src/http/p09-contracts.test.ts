// P9 HTTP contracts (phase-09 plan §7.1, §7.2, §8.9, §9.4, §11; interface check §0.17–§0.19): the fixtures parse, the
// bodies refuse what the plan refuses (strict, one source, required pairs), the codes are the right alphabets, the
// public projections carry nothing private and stay within their byte budgets, and the registry entries carry the
// §7.1 auth, cache tier, limits, idempotency and class (no route with auth ≠ public declares a public tier).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CHALLENGE_CODE_ALPHABET,
  CHALLENGE_DAILY_CAP,
  CHALLENGE_OPEN_MAX,
  CHALLENGE_TTL_HOURS,
  challengeCacheTag,
  ChallengeAcceptData,
  ChallengeCode,
  ChallengeConflictDetails,
  ChallengeCreateBody,
  ChallengeCreateData,
  challengeEmitDedupeKey,
  ChallengeGoneDetails,
  challengeImagePath,
  challengeJoinPath,
  ChallengePublic,
  challengeSharePath,
  PlayRateLimitDetails,
  PositionSlug,
  Username,
} from "./challenges";
import { CONFLICT_REASONS, GONE_REASONS, RATE_LIMIT_REASONS } from "./codes";
import { cacheTierOf, endpointProblems, expectedErrorCodes, PRIVATE_CACHE_TIERS, rateLimitsOf } from "./endpoint";
import {
  challengeAcceptFixture,
  challengeCreateFixture,
  challengePublicFixture,
  P09_CHALLENGE_CODE,
  prefsFixture,
  shareCreateFixture,
  sharePublicFixture,
} from "./fixtures/p09";
import {
  POSITION_SHARE_DAILY_CAP,
  positionShareImagePath,
  positionSharePath,
  SHARE_NOTE_MAX,
  SharePositionConflictDetails,
  SharePositionCreateBody,
  SharePositionCreateData,
  SharePositionGoneDetails,
  SharePublic,
} from "./position-share";
import {
  PlayPrefs,
  PreferencesV1,
  PreferencesV1Patch,
  PrefsData,
  PrefsPatchBody,
  TC_PRESET_KEYS,
  TC_PRESET_SECONDS,
  TcPreset,
} from "./preferences";
import { prefsSectionDefaults } from "./preferences.plain";
import { getEndpoint, HTTP_ENDPOINTS } from "./registry/index";
import { playEndpoints } from "./registry/play";
import { SHARE_CODE_ALPHABET, shareCacheTag, ShareCode } from "./share";

const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8");
const ok = (schema: { safeParse(v: unknown): { success: boolean; error?: { message: string } } }, value: unknown, label: string) => {
  const r = schema.safeParse(value);
  assert.equal(r.success, true, `${label}: ${r.success ? "" : r.error?.message}`);
};
const refused = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown, label: string) =>
  assert.equal(schema.safeParse(value).success, false, label);

describe("P9 codes, slugs and usernames", () => {
  it("challenge codes are 8 upper-case Crockford characters; share codes stay P3's lower-case alphabet (R25)", () => {
    assert.equal(CHALLENGE_CODE_ALPHABET, SHARE_CODE_ALPHABET.toUpperCase());
    assert.equal(new Set(CHALLENGE_CODE_ALPHABET).size, 32);
    for (const banned of ["I", "L", "O", "U"]) assert.equal(CHALLENGE_CODE_ALPHABET.includes(banned), false, banned);
    ok(ChallengeCode, P09_CHALLENGE_CODE, "8KQ2XM7P");
    ok(ChallengeCode, "0123ZZZZ", "digits and Z");
    for (const bad of ["8kq2xm7p", "8KQ2", "8KQ2XM7PX", "8KQ2XM7U", "8KQ2XMOP", "8KQ2-XM7", "8KQ2XM7I"]) refused(ChallengeCode, bad, bad);
    ok(ShareCode, "8kq2xh4m", "share");
    refused(ShareCode, P09_CHALLENGE_CODE, "a challenge code is not a share code");
  });

  it("position slugs cover today's cuid refs and P8's kebab slugs; usernames are P10's pattern", () => {
    for (const slug of ["cm3k9xpos0001slzpopera00a", "morphy-vs-duke-karl-of-brunswick-and-count-isouard-paris-1858", "a"]) ok(PositionSlug, slug, slug);
    for (const bad of ["-opera", "Opera", "opera game", "x".repeat(81), "", "a/b"]) refused(PositionSlug, bad, bad);
    for (const name of ["martin_k", "abc", "A_b_9".padEnd(20, "x")]) ok(Username, name, name);
    for (const bad of ["ab", "@martin_k", "martin-k", "x".repeat(21)]) refused(Username, bad, bad);
  });

  it("paths, tags and the emit dedupe key have one spelling", () => {
    assert.equal(challengeJoinPath(P09_CHALLENGE_CODE), "/join/8KQ2XM7P");
    assert.equal(challengeSharePath(P09_CHALLENGE_CODE), "/play/friend/8KQ2XM7P");
    assert.equal(challengeImagePath(P09_CHALLENGE_CODE), "/og/challenge/8KQ2XM7P");
    assert.equal(challengeCacheTag(P09_CHALLENGE_CODE), "challenge:8KQ2XM7P");
    assert.equal(challengeEmitDedupeKey(P09_CHALLENGE_CODE, "challenge:accepted"), "chl:8KQ2XM7P:challenge:accepted");
    assert.equal(positionSharePath("8kq2xh4m"), "/s/8kq2xh4m");
    assert.equal(positionShareImagePath("8kq2xh4m", 3), "/og/position/8kq2xh4m?v=3");
    assert.equal(shareCacheTag("8kq2xh4m"), "share:8kq2xh4m", "P3's tag: SP-2, the page and OG-2 purge together");
    assert.deepEqual([CHALLENGE_TTL_HOURS, CHALLENGE_OPEN_MAX, CHALLENGE_DAILY_CAP, POSITION_SHARE_DAILY_CAP], [24, 5, 50, 20]);
  });
});

describe("CHL-1 body", () => {
  const start = { startFrom: "start", tc: "5+3", color: "random" };

  it("accepts each start with its required position, and defaults rated to true", () => {
    const parsed = ChallengeCreateBody.parse(start);
    assert.equal(parsed.rated, true);
    ok(ChallengeCreateBody, { ...start, rated: false }, "casual");
    ok(ChallengeCreateBody, { startFrom: "legend", positionSlug: "cm3k9xpos0001slzpopera00a", tc: "10+0", color: "white" }, "legend");
    ok(ChallengeCreateBody, { startFrom: "shared", sharedCode: "8kq2xh4m", tc: "3+2", color: "black" }, "shared");
  });

  it("refuses a missing or unexpected position, arbitrary clocks, unknown keys and wire colours", () => {
    refused(ChallengeCreateBody, { ...start, startFrom: "legend" }, "legend without slug");
    refused(ChallengeCreateBody, { ...start, startFrom: "shared" }, "shared without code");
    refused(ChallengeCreateBody, { ...start, positionSlug: "cm3k9xpos0001slzpopera00a" }, "start with a slug");
    refused(ChallengeCreateBody, { ...start, sharedCode: "8kq2xh4m" }, "start with a share code");
    refused(ChallengeCreateBody, { startFrom: "legend", positionSlug: "opera", sharedCode: "8kq2xh4m", tc: "5+3", color: "white" }, "two sources");
    refused(ChallengeCreateBody, { ...start, tc: "4+2" }, "not a hub preset");
    refused(ChallengeCreateBody, { ...start, color: "w" }, "the hub spells colours white/black/random");
    refused(ChallengeCreateBody, { ...start, opponent: "martin_k" }, "the opponent hint is never sent (§11.2)");
    refused(ChallengeCreateBody, { ...start, startFrom: "shared", sharedCode: "8KQ2XH4M" }, "share codes are lower case");
  });
});

describe("CHL-2 / CHL-3 payloads", () => {
  it("every status and start parses, typical and worst case", () => {
    for (const status of ["open", "accepted", "expired", "cancelled", "declined", "unavailable"] as const) {
      for (const start of ["start", "legend", "shared"] as const) {
        ok(ChallengePublic, challengePublicFixture(status, { start }), `${status} ${start}`);
        ok(ChallengePublic, challengePublicFixture(status, { start, worst: true }), `${status} ${start} worst`);
      }
    }
    ok(ChallengeCreateData, challengeCreateFixture(), "create");
    ok(ChallengeAcceptData, challengeAcceptFixture(), "accept");
  });

  it("the public projection exposes no ids, emails or billing state, and stays ≤ 1.2 kB (§9.4)", () => {
    const worst = challengePublicFixture("accepted", { start: "legend", worst: true });
    assert.deepEqual(Object.keys(worst.creator).sort(), ["avatarUrl", "displayName", "initials", "provisional", "rating", "ref", "username"]);
    const text = JSON.stringify(worst);
    for (const banned of ["email", "creatorId", "\"id\"", "entitlement", "member", "clerk_"]) assert.equal(text.includes(banned), false, banned);
    assert.ok(bytes(worst) <= 1_200, `${bytes(worst)} B`);
  });

  it("refuses an unknown status, a 4-character code, a 3-character initials and the 'unavailable' reason leaking", () => {
    const c = challengePublicFixture();
    refused(ChallengePublic, { ...c, status: "creator_unavailable" }, "the reason is never exposed");
    refused(ChallengePublic, { ...c, code: "8KQ2" }, "4-char code");
    refused(ChallengePublic, { ...c, creator: { ...c.creator, initials: "MKX" } }, "initials");
    refused(ChallengePublic, { ...c, studySeconds: 15 }, "study length");
    refused(ChallengeAcceptData, { ...challengeAcceptFixture(), you: "white" }, "wire colour");
  });

  it("error details use registered reasons only", () => {
    for (const reason of ChallengeConflictDetails.shape.reason.options) assert.ok((CONFLICT_REASONS as readonly string[]).includes(reason), reason);
    for (const reason of ChallengeGoneDetails.shape.reason.options) assert.ok((GONE_REASONS as readonly string[]).includes(reason), reason);
    for (const reason of PlayRateLimitDetails.shape.reason.unwrap().options) assert.ok((RATE_LIMIT_REASONS as readonly string[]).includes(reason), reason);
    assert.ok((CONFLICT_REASONS as readonly string[]).includes(SharePositionConflictDetails.shape.reason.value));
    assert.ok((GONE_REASONS as readonly string[]).includes(SharePositionGoneDetails.shape.reason.value));
    ok(ChallengeConflictDetails, { reason: "already_started", gameRef: challengeAcceptFixture().gameRef }, "already_started");
    ok(PlayRateLimitDetails, { window: "day", reason: "challenge_daily_limit" }, "daily cap");
    refused(PlayRateLimitDetails, { window: "hour" }, "window");
  });
});

describe("SP-1 / SP-2 payloads", () => {
  it("accepts exactly one source, with sourcePly only alongside sourceGameRef", () => {
    ok(SharePositionCreateBody, { positionSlug: "cm3k9xpos0001slzpopera00a", note: "Find Morphy's move." }, "practice");
    ok(SharePositionCreateBody, { fen: "8/8/4k3/8/2K5/8/4P3/8 w - - 0 1" }, "raw FEN");
    ok(SharePositionCreateBody, { sourceGameRef: challengeAcceptFixture().gameRef, sourcePly: 22 }, "own game");
    refused(SharePositionCreateBody, {}, "no source");
    refused(SharePositionCreateBody, { fen: "8/8/4k3/8/2K5/8/4P3/8 w - - 0 1", positionSlug: "opera" }, "two sources");
    refused(SharePositionCreateBody, { sourceGameRef: challengeAcceptFixture().gameRef }, "game without ply");
    refused(SharePositionCreateBody, { fen: "8/8/4k3/8/2K5/8/4P3/8 w - - 0 1", sourcePly: 3 }, "ply without game");
    refused(SharePositionCreateBody, { fen: "not a fen" }, "FEN shape");
    refused(SharePositionCreateBody, { fen: "8/8/4k3/8/2K5/8/4P3/8 w - - 0 1", note: "x".repeat(401) }, "note over the input limit");
    refused(SharePositionCreateBody, { fen: "8/8/4k3/8/2K5/8/4P3/8 w - - 0 1", from: "review" }, "strict");
    ok(SharePositionCreateData, shareCreateFixture(), "create data");
  });

  it("every SharePublic kind parses, carries no game ref or opponent, and stays ≤ 1 kB (§9.4)", () => {
    for (const kind of ["practice", "game", "fen"] as const) {
      const s = sharePublicFixture(kind, { worst: true });
      ok(SharePublic, s, kind);
      assert.ok(bytes(s) <= 1_000, `${kind}: ${bytes(s)} B`);
      const text = JSON.stringify(s);
      assert.equal(text.includes(challengeAcceptFixture().gameRef), false, "no game ref");
      for (const banned of ["gameRef", "opponent", "ply\"", "moves", "ownerId"]) assert.equal(text.includes(banned), false, banned);
    }
    const s = sharePublicFixture("practice");
    refused(SharePublic, { ...s, note: "x".repeat(SHARE_NOTE_MAX + 1) }, "stored note limit");
    refused(SharePublic, { ...s, themes: ["a", "b", "c", "d", "e"] }, "≤ 4 themes");
    refused(SharePublic, { ...s, imageVersion: 0 }, "imageVersion starts at 1");
  });
});

describe("preferences", () => {
  it("TC presets: the nine hub keys, in order, with their seconds", () => {
    assert.deepEqual([...TC_PRESET_KEYS], ["1+0", "2+1", "3+0", "3+2", "5+0", "5+3", "10+0", "15+10", "30+0"]);
    for (const key of TC_PRESET_KEYS) {
      const [min, inc] = key.split("+").map(Number) as [number, number];
      assert.deepEqual(TC_PRESET_SECONDS[key], { initialSeconds: min * 60, incrementSeconds: inc }, key);
    }
    refused(TcPreset, "4+2", "4+2");
  });

  it("PreferencesV1 parses {} to defaults and reads P10's sections (P10 replaced the placeholders); play leaves are validated", () => {
    const empty = PreferencesV1.parse({});
    // P10 (phase-10 §7.2) replaced P9's permissive placeholders with its sections, each defaulted.
    assert.deepEqual(empty, { v: 1, ...prefsSectionDefaults(), play: {} });
    const withP10 = PreferencesV1.parse({ board: { theme: "walnut", coords: "inside" }, sound: { volume: 60 }, play: { tc: "5+3" } });
    assert.deepEqual(withP10.board, { ...prefsSectionDefaults().board, theme: "walnut", coords: "inside" }, "a P10 row still parses here");
    refused(PreferencesV1, { play: { botStrength: 1000 } }, "not a slider stop");
    refused(PreferencesV1, { play: { lastTab: "arena" } }, "not a tab");
    refused(PreferencesV1, { v: 2 }, "v");
    ok(PrefsData, prefsFixture("fresh"), "fresh");
    ok(PrefsData, prefsFixture("saved"), "saved");
    assert.ok(bytes(prefsFixture("saved")) <= 4_096, "PATCH answer ≤ 4 kB");
    assert.deepEqual(PlayPrefs.parse({ tc: "5+3", unknown: 1 }), { tc: "5+3" }, "unknown play leaves are stripped");
  });

  it("the patch keeps play leaves (null resets one) and P10's sections; unknown sections and keys are stripped", () => {
    const body = PrefsPatchBody.parse({
      patch: { play: { tc: "3+2", botStrength: null }, board: { theme: "walnut" }, train: { cap: 3 } },
      baseVersion: 12,
      extra: true,
    });
    // P10 widened PreferencesV1Patch to a deep partial of its sections (phase-10 §7.2); `train` is no section.
    assert.deepEqual(body, { patch: { play: { tc: "3+2", botStrength: null }, board: { theme: "walnut" } }, baseVersion: 12 });
    refused(PrefsPatchBody, { patch: { play: { tc: "4+2" } }, baseVersion: 0 }, "invalid leaf → 400");
    refused(PrefsPatchBody, { patch: {}, baseVersion: -1 }, "baseVersion");
    assert.deepEqual(PreferencesV1Patch.parse({}), {});
  });
});

describe("registry/play.ts (§7.1)", () => {
  const ids = Object.values(playEndpoints).map((e) => e.id);

  it("declares CHL-1…5, SP-1…3 and ME-3a/b with valid entries", () => {
    assert.deepEqual(ids, [
      // Native 10 B1, B2: the hub's reads for the apps.
      "play.hub", "play.legend.resume",
      "challenges.create", "challenges.get", "challenges.accept", "challenges.decline", "challenges.cancel",
      "shared-positions.create", "shared-positions.get", "shared-positions.revoke",
      "me.preferences.get", "me.preferences.update",
    ]);
    for (const e of Object.values(playEndpoints)) assert.deepEqual(endpointProblems(e), [], e.id);
    for (const id of ids) assert.ok(HTTP_ENDPOINTS.some((e) => e.id === id), id);
  });

  it("auth per §11.1: create and accept need membership; decline, cancel, revoke and prefs a session; the two GETs are public", () => {
    const auth = Object.fromEntries(Object.values(playEndpoints).map((e) => [e.id, e.auth]));
    assert.deepEqual(auth, {
      "play.hub": "member", "play.legend.resume": "member",
      "challenges.create": "member", "challenges.get": "public", "challenges.accept": "member", "challenges.decline": "user",
      "challenges.cancel": "user", "shared-positions.create": "member", "shared-positions.get": "public",
      "shared-positions.revoke": "user", "me.preferences.get": "user", "me.preferences.update": "user",
    });
  });

  it("no P9 route with auth ≠ public declares a public tier; the public GETs are public-static with the §7.1 windows", () => {
    for (const e of Object.values(playEndpoints)) {
      const tier = cacheTierOf(e);
      if (e.auth !== "public") assert.ok((PRIVATE_CACHE_TIERS as readonly string[]).includes(tier), `${e.id}: ${tier}`);
      else assert.equal(tier, "public-static", e.id);
    }
    assert.deepEqual(getEndpoint("challenges.get").publicStatic, { sMaxAge: 10, swr: 30, tags: ["challenges"] });
    assert.deepEqual(getEndpoint("shared-positions.get").publicStatic, { sMaxAge: 3_600, swr: 86_400, tags: ["shared-positions"] });
    assert.equal(getEndpoint("me.preferences.get").cache, "private-etag");
    for (const id of ["challenges.create", "challenges.accept", "challenges.decline", "challenges.cancel", "shared-positions.create", "shared-positions.revoke", "me.preferences.update"] as const) {
      assert.equal(cacheTierOf(getEndpoint(id)), "no-store", id);
    }
  });

  it("rate limits: the §7.1 burst windows per user (daily caps are durable, counted in the domain)", () => {
    const limits = Object.fromEntries(Object.values(playEndpoints).map((e) => [e.id, rateLimitsOf(e)]));
    assert.deepEqual(limits["challenges.create"], [{ bucket: "challenge-create", limit: 10, windowSec: 60, by: "user" }]);
    assert.deepEqual(limits["challenges.accept"], [{ bucket: "challenge-accept", limit: 10, windowSec: 60, by: "user" }]);
    for (const id of ["challenges.decline", "challenges.cancel", "shared-positions.revoke"]) {
      assert.deepEqual(limits[id], [{ bucket: "play-write", limit: 30, windowSec: 60, by: "user" }], id);
    }
    assert.deepEqual(limits["shared-positions.create"], [{ bucket: "share-burst", limit: 5, windowSec: 60, by: "user" }]);
    assert.deepEqual(limits["me.preferences.update"], [{ bucket: "prefs", limit: 120, windowSec: 60, by: "user" }]);
    assert.deepEqual(limits["challenges.get"], [], "edge WAF, not the app limiter");
    assert.deepEqual(limits["me.preferences.get"], []);
  });

  it("statuses, idempotency errors and the domain errors of §7.1", () => {
    assert.equal(getEndpoint("challenges.create").status, 201);
    assert.equal(getEndpoint("shared-positions.create").status, 201);
    for (const id of ["challenges.decline", "challenges.cancel", "shared-positions.revoke"] as const) assert.equal(getEndpoint(id).status, 204, id);
    for (const id of ["challenges.create", "shared-positions.create"] as const) {
      const codes = expectedErrorCodes(getEndpoint(id));
      for (const code of ["idempotency_key_reused", "in_flight", "illegal_position", "not_found", "subscription_required", "rate_limited"] as const) {
        assert.ok(codes.includes(code), `${id} ${code}`);
      }
    }
    const accept = expectedErrorCodes(getEndpoint("challenges.accept"));
    for (const code of ["conflict", "gone", "not_found", "subscription_required", "rate_limited"] as const) assert.ok(accept.includes(code), code);
    assert.ok(expectedErrorCodes(getEndpoint("challenges.cancel")).includes("forbidden"));
    assert.ok(expectedErrorCodes(getEndpoint("shared-positions.get")).includes("gone"));
    assert.ok(expectedErrorCodes(getEndpoint("shared-positions.revoke")).includes("forbidden"));
    assert.equal(expectedErrorCodes(getEndpoint("challenges.get")).includes("unauthorized"), false, "public: never reads a session");
  });

  it("classes per api-perf: writes W1/W2, reads R1", () => {
    const cls = Object.fromEntries(Object.values(playEndpoints).map((e) => [e.id, e.class]));
    assert.deepEqual(cls, {
      "play.hub": "R1", "play.legend.resume": "R1",
      "challenges.create": "W2", "challenges.get": "R1", "challenges.accept": "W2", "challenges.decline": "W1",
      "challenges.cancel": "W1", "shared-positions.create": "W2", "shared-positions.get": "R1",
      "shared-positions.revoke": "W1", "me.preferences.get": "R1", "me.preferences.update": "W1",
    });
  });
});
