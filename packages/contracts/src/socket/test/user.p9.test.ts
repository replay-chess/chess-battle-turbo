// P9's user-room events and token claim (phase-09 plan §7.3, §7.4, §7.7, §5.4, §9.4; interface check §0.11, §0.12):
// `challenge:accepted`, `challenge:declined` and `prefs:updated` in the emit registry (user rooms only, no seq, ≤ 120 B
// with a 25-character ref and a clipped 40-character name), emitted by the web only; the display-name clip; and the
// optional `r` rating claim (a P2-era token without it still verifies, strict claims still refuse unknown keys).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { challengeEmitDedupeKey } from "../../http/challenges";
import { kidMayEmit, parseKeyRing } from "../../internal/auth";
import { EmitBody } from "../internal";
import {
  USER_FIXTURE_CHALLENGE_CODE,
  USER_FIXTURE_CHALLENGE_GAME_REF,
  USER_FIXTURE_LONG_NAME,
  userEventFixtures,
  worstUserEventFixtures,
} from "../fixtures/user";
import { SOCKET_TOKEN_MAX_CHARS } from "../limits";
import { EMIT_EVENTS, emitEventFor, SERVER_EVENTS } from "../registry";
import { mintSocketToken, RatingClaim, signSocketToken, type SocketTokenClaims, verifySocketTokenDetailed } from "../token";
import {
  CHALLENGE_EVENT_NAME_MAX_BYTES,
  ChallengeAcceptedEvent,
  ChallengeDeclinedEvent,
  clipDisplayName,
  PrefsUpdatedEvent,
  USER_EVENT_BUDGETS,
  USER_EVENTS,
} from "../user";
import { BLACK_REF, T0 } from "./fixtures";

const P9_EVENTS = ["challenge:accepted", "challenge:declined", "challenge:invited", "prefs:updated"] as const;
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8");
const utf8 = (s: string) => Buffer.byteLength(s, "utf8");

describe("P9 emit registry entries", () => {
  it("registers the three events with their schema, user rooms only, no seq, live in production", () => {
    for (const name of P9_EVENTS) {
      const spec = EMIT_EVENTS[name];
      assert.equal(spec.schema, USER_EVENTS[name], name);
      assert.deepEqual([...spec.to], ["user"], name);
      assert.equal(spec.seq, false, name);
      assert.equal(spec.budget, USER_EVENT_BUDGETS[name], name);
      assert.equal("devOnly" in spec, false, name);
      assert.ok(name in SERVER_EVENTS, name);
      for (const env of ["dev", "test", "production"]) assert.ok(emitEventFor(name, env).ok, `${name} in ${env}`);
    }
  });

  it("typical and worst fixtures parse; the worst case is within the plan's 120 B and the budget is tight", () => {
    const typical = userEventFixtures();
    const worst = worstUserEventFixtures();
    for (const name of P9_EVENTS) {
      assert.equal(USER_EVENTS[name].safeParse(typical[name]).success, true, `${name} typical`);
      assert.equal(USER_EVENTS[name].safeParse(worst[name]).success, true, `${name} worst`);
      assert.ok(USER_EVENT_BUDGETS[name] <= 120, `${name}: the plan's budget is 120 B`);
      const size = bytes(worst[name]);
      assert.ok(size <= USER_EVENT_BUDGETS[name], `${name} worst ${size} B > ${USER_EVENT_BUDGETS[name]} B`);
      assert.ok(size >= USER_EVENT_BUDGETS[name] * 0.8, `${name}: budget ${USER_EVENT_BUDGETS[name]} B is loose for ${size} B`);
    }
  });

  it("only the web may emit them (the worker cannot fake a challenge answer or a prefs change)", () => {
    for (const name of P9_EVENTS) {
      assert.equal(kidMayEmit("web", name), true, `web → ${name}`);
      for (const kid of ["wk", "ops", "ws", "webwk", "opswk", "nope"]) assert.equal(kidMayEmit(kid, name), false, `${kid} → ${name}`);
    }
  });

  it("fits the /internal/emit body with the challenge dedupe key", () => {
    const fixtures = userEventFixtures();
    for (const name of ["challenge:accepted", "challenge:declined"] as const) {
      const body = {
        v: 1,
        targets: [{ userRef: BLACK_REF }],
        event: name,
        data: fixtures[name],
        dedupeKey: challengeEmitDedupeKey(USER_FIXTURE_CHALLENGE_CODE, name),
      };
      assert.equal(EmitBody.safeParse(body).success, true, name);
      assert.equal(body.dedupeKey, `chl:${USER_FIXTURE_CHALLENGE_CODE}:${name}`);
    }
    assert.equal(EmitBody.safeParse({ v: 1, targets: [{ userRef: BLACK_REF }], event: "prefs:updated", data: fixtures["prefs:updated"] }).success, true);
  });

  it("refuses a missing v, a lower-case or short code, a long name and a bad version", () => {
    const accepted = userEventFixtures()["challenge:accepted"];
    assert.equal(ChallengeAcceptedEvent.safeParse({ ...accepted, v: undefined }).success, false);
    assert.equal(ChallengeAcceptedEvent.safeParse({ ...accepted, code: "8kq2xm7p" }).success, false);
    assert.equal(ChallengeAcceptedEvent.safeParse({ ...accepted, code: "8KQ2" }).success, false, "the design's 4-char code is guessable");
    assert.equal(ChallengeAcceptedEvent.safeParse({ ...accepted, gameRef: "42" }).success, false);
    assert.equal(ChallengeAcceptedEvent.safeParse({ ...accepted, by: { displayName: USER_FIXTURE_LONG_NAME } }).success, false, "unclipped 40 chars");
    assert.equal(ChallengeAcceptedEvent.safeParse({ ...accepted, by: { displayName: "é".repeat(20) } }).success, false, "40 bytes of UTF-8");
    assert.equal(ChallengeDeclinedEvent.safeParse({ ...userEventFixtures()["challenge:declined"], by: {} }).success, false);
    assert.equal(PrefsUpdatedEvent.safeParse({ v: 1, version: -1 }).success, false);
    assert.equal(PrefsUpdatedEvent.safeParse({ v: 1, version: 3, prefs: {} }).success, true, "extra fields are stripped (skew rule)");
    assert.equal(accepted.gameRef, USER_FIXTURE_CHALLENGE_GAME_REF);
  });
});

describe("clipDisplayName", () => {
  it("passes names within the limit and cuts longer ones to whole characters plus an ellipsis", () => {
    assert.equal(clipDisplayName("martin_k"), "martin_k");
    assert.equal(clipDisplayName("  Priya Raman  "), "Priya Raman");
    const clipped = clipDisplayName(USER_FIXTURE_LONG_NAME);
    assert.ok(clipped.endsWith("…"));
    assert.ok(utf8(clipped) <= CHALLENGE_EVENT_NAME_MAX_BYTES, `${utf8(clipped)} B`);
    assert.ok(USER_FIXTURE_LONG_NAME.startsWith(clipped.slice(0, -1).trimEnd()));
    for (const name of ["😀".repeat(12), "Ærøskøbing Ångström Ñandú Çelik", "名前".repeat(10), "a".repeat(32), "a".repeat(33)]) {
      const out = clipDisplayName(name);
      assert.ok(utf8(out) <= CHALLENGE_EVENT_NAME_MAX_BYTES, `${name}: ${utf8(out)} B`);
      assert.equal(out.includes("�"), false, "never splits a code point");
      assert.equal(ChallengeDeclinedEvent.safeParse({ v: 1, code: USER_FIXTURE_CHALLENGE_CODE, by: { displayName: out } }).success, true, name);
    }
    assert.equal(clipDisplayName("a".repeat(32)), "a".repeat(32));
    assert.equal(clipDisplayName("   "), "Your friend");
  });
});

describe("socket token: the optional r claim", () => {
  const key = randomBytes(32).toString("base64");
  const ring = parseKeyRing(`k1:${key}`);
  const iat = Math.floor(T0 / 1000);
  const base: SocketTokenClaims = { v: 2, sub: BLACK_REF, iat, exp: iat + 900, env: "dev", ent: iat + 86_400, role: "user", name: "martin_k", kid: "k1" };

  it("a P2-era token (no r) still verifies, and its claims come back without r", () => {
    const result = verifySocketTokenDetailed(signSocketToken(base, ring), ring, T0, "dev");
    assert.ok(result.ok);
    assert.equal(result.ok && "r" in result.claims, false);
  });

  it("a token with ratings for some or all pools verifies and round-trips", () => {
    for (const r of [{ blitz: [1184, 87, 23] }, { bullet: [1312, 140, 4], blitz: [1184, 87, 23], rapid: [1500, 350, 0] }, {}]) {
      const claims = { ...base, r } as SocketTokenClaims;
      const result = verifySocketTokenDetailed(signSocketToken(claims, ring), ring, T0, "dev");
      assert.ok(result.ok, JSON.stringify(r));
      assert.deepEqual(result.ok && result.claims.r, r);
    }
  });

  it("refuses a malformed r (strict claims stay strict)", () => {
    for (const r of [{ blitz: [1184, 87] }, { blitz: [1184.5, 87, 3] }, { classical: [1500, 350, 0] }, { blitz: ["1184", 87, 3] }, { blitz: [-1, 87, 3] }]) {
      assert.equal(RatingClaim.safeParse(r).success, false, JSON.stringify(r));
      assert.throws(() => signSocketToken({ ...base, r } as unknown as SocketTokenClaims, ring), JSON.stringify(r));
    }
    // An unknown top-level claim is still refused (a P2 server refuses `r` the same way: interface check §0.11).
    assert.throws(() => signSocketToken({ ...base, ratings: {} } as unknown as SocketTokenClaims, ring));
  });

  it("the longest realistic token (40-character name, all three pools, a 64-character e2eRun) stays under the size cap", () => {
    const { token } = mintSocketToken(
      {
        sub: BLACK_REF,
        env: "test",
        ent: iat + 86_400 * 365,
        role: "admin",
        name: USER_FIXTURE_LONG_NAME,
        e2eRun: "r".repeat(64),
        r: { bullet: [2847, 350, 99_999], blitz: [2312, 350, 99_999], rapid: [1999, 350, 99_999] },
      },
      ring,
      T0,
    );
    assert.ok(token.length <= SOCKET_TOKEN_MAX_CHARS, `${token.length} chars`);
    assert.ok(verifySocketTokenDetailed(token, ring, T0, "test").ok);
  });
});
