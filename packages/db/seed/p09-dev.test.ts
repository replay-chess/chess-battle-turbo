// Pure parts of the P9 dev seed (phase-09 plan §6.8). The seed itself runs on a local Postgres through the product's
// writers (socket, domain, worker statement); its run and the states it reaches are recorded in the WP-I1 hand-back.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { encodeShareCode } from "@repo/contracts/http/share";
import {
  P09_DEV_GAMES,
  P09_DEV_HISTORY,
  P09_DEV_PERSONAS,
  P09_DEV_USERS,
  SEED_CHALLENGES,
  SEED_LAPSED_CHALLENGE,
  SEED_SHARES,
  challengeBytes,
  fixedRandom,
  historySql,
  shareBytes,
} from "./p09-dev";
import { SHARED_LETTER_EMAIL } from "./writer";

const CROCKFORD_UPPER = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/** The game-core encoder, re-stated (packages/db does not depend on @repo/game-core). */
function encodeChallenge(bytes: Uint8Array): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let value = 0;
  for (const b of bytes) value = value * 256 + b;
  let out = "";
  for (let i = 0; i < 8; i++) {
    out = alphabet.charAt(value % 32) + out;
    value = Math.floor(value / 32);
  }
  return out;
}

describe("P9 dev seed data", () => {
  it("the fixed challenge codes are valid Crockford codes the generator yields from their bytes", () => {
    for (const code of [...Object.values(SEED_CHALLENGES), SEED_LAPSED_CHALLENGE]) {
      assert.match(code, CROCKFORD_UPPER, code);
      assert.equal(encodeChallenge(challengeBytes(code)), code);
    }
  });

  it("the fixed share codes round-trip through P3's share encoder", () => {
    for (const code of Object.values(SEED_SHARES)) assert.equal(encodeShareCode(shareBytes(code)), code);
  });

  it("a code with I, L, O or U is refused", () => {
    for (const bad of ["SEEDLAP1", "SEEDOFF1", "SEEDIII1", "SEEDUUU1"]) assert.throws(() => challengeBytes(bad), /alphabet/);
  });

  it("fixedRandom answers once; a collision retry throws instead of writing a random code", () => {
    const r = fixedRandom(challengeBytes("SEEDAAA1"));
    assert.equal(encodeChallenge(r(5)), "SEEDAAA1");
    assert.throws(() => r(5), /--reset/);
  });

  it("personas are synthetic, never the shared e2e letters, and `new` has no rating", () => {
    for (const p of P09_DEV_PERSONAS) {
      assert.match(P09_DEV_USERS[p].email, /@replaychess\.local$/);
      assert.equal(SHARED_LETTER_EMAIL.test(P09_DEV_USERS[p].email), false);
    }
    assert.deepEqual(P09_DEV_HISTORY.new, []);
    assert.ok(P09_DEV_HISTORY.member.some((h) => h.pool === "BULLET" && h.games < 5), "a provisional pool");
  });

  it("the week has five rated games, at most three per pair (the per-day pair cap), in the plan's sign pattern", () => {
    assert.equal(P09_DEV_GAMES.length, 5);
    assert.ok(P09_DEV_GAMES.filter((g) => g.opponent === "trial").length <= 3);
    assert.deepEqual(P09_DEV_GAMES.map((g) => g.memberWins), [true, false, true, true, false]);
    assert.equal(P09_DEV_GAMES.filter((g) => g.via === "challenge").length, 1);
  });

  it("the history upsert writes UTC timestamps and the pool as the enum", () => {
    const sql = historySql(7n, { pool: "BLITZ", rating: 1171, rd: 64, games: 37, peak: 1231 });
    assert.match(sql.text, /"TimeClass"/);
    assert.match(sql.text, /now\(\) AT TIME ZONE 'UTC'/);
    assert.doesNotMatch(sql.text.replace(/now\(\) AT TIME ZONE 'UTC'/g, ""), /now\(\)/);
    assert.match(sql.text, /ON CONFLICT \("userId", pool\)/);
  });
});
