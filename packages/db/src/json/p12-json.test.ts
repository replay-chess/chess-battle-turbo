// The M12 JSON column shapes (phase-12 plan 6.8): ScoringV1 is the column default of tournaments.scoring and only the
// plan's constants validate; FinalStandingsV1 holds 256 real-sized rows under its 64 KB cap, keeps the D12-13 order
// and w + d + l = games, carries a deleted member as a name snapshot only, and has a closed key set (no email, no
// token); games.meta keeps the INT-10 pairing id.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_SCORING,
  FINAL_STANDINGS_MAX_BYTES,
  FINAL_STANDINGS_MAX_ROWS,
  SCORING_MAX_BYTES,
  buildFinalStandings,
  buildGameMeta,
  buildScoring,
  parseFinalStandings,
  parseGameMeta,
  parseScoring,
  scoringOrDefault,
  type FinalStandingsRowV1,
  type GameMetaV1Input,
} from "./index";

const here = path.dirname(fileURLToPath(import.meta.url));
const DB_DIR = path.join(here, "../..");

describe("ScoringV1 (tournaments.scoring)", () => {
  it("the default document is the column default of the migration and of schema.prisma", () => {
    const migration = readFileSync(path.join(DB_DIR, "prisma/migrations/20261203100000_m12_tournaments_admin/migration.sql"), "utf8");
    const sqlDefault = /"scoring" JSONB NOT NULL DEFAULT '([^']+)'/.exec(migration)?.[1];
    assert.ok(sqlDefault, "the migration sets a scoring default");
    assert.deepEqual(JSON.parse(sqlDefault), DEFAULT_SCORING);
    const schema = readFileSync(path.join(DB_DIR, "prisma/schema.prisma"), "utf8");
    const prismaDefault = /scoring\s+Json\s+@default\("((?:[^"\\]|\\.)*)"\)/.exec(schema)?.[1];
    assert.ok(prismaDefault, "schema.prisma sets a scoring default");
    assert.deepEqual(JSON.parse(prismaDefault.replace(/\\"/g, '"')), DEFAULT_SCORING);
    assert.equal(sqlDefault, JSON.stringify(DEFAULT_SCORING));
  });

  it("builds the defaults within the size cap and refuses anything but the plan's constants", () => {
    const built = buildScoring();
    assert.deepEqual(built, { v: 1, win: 2, draw: 1, fire: true, earlyDrawPly: 20 });
    assert.ok(Buffer.byteLength(JSON.stringify(built)) <= SCORING_MAX_BYTES);
    assert.deepEqual(buildScoring({ ...DEFAULT_SCORING, fire: false, earlyDrawPly: 0 }), { v: 1, win: 2, draw: 1, fire: false, earlyDrawPly: 0 });
    assert.equal(buildScoring({ ...DEFAULT_SCORING, earlyDrawPly: 40 }).earlyDrawPly, 40);
    for (const bad of [
      { ...DEFAULT_SCORING, v: 2 },
      { ...DEFAULT_SCORING, win: 3 },
      { ...DEFAULT_SCORING, draw: 0.5 },
      { ...DEFAULT_SCORING, earlyDrawPly: 41 },
      { ...DEFAULT_SCORING, earlyDrawPly: -1 },
      { ...DEFAULT_SCORING, earlyDrawPly: 10.5 },
      { ...DEFAULT_SCORING, fire: "yes" },
      { ...DEFAULT_SCORING, extra: 1 },
      { v: 1, win: 2, draw: 1, fire: true },
    ]) {
      assert.throws(() => buildScoring(bad), JSON.stringify(bad));
    }
  });

  it("reads leniently: null for a malformed value, the defaults for code that must score", () => {
    assert.equal(parseScoring(null), null);
    assert.equal(parseScoring({ v: 1 }), null);
    assert.equal(parseScoring("{}"), null);
    assert.deepEqual(parseScoring(DEFAULT_SCORING), DEFAULT_SCORING);
    assert.deepEqual(scoringOrDefault(undefined), DEFAULT_SCORING);
    assert.deepEqual(scoringOrDefault({ ...DEFAULT_SCORING, fire: false }), { ...DEFAULT_SCORING, fire: false });
    const copy = scoringOrDefault(null);
    copy.earlyDrawPly = 0;
    assert.equal(DEFAULT_SCORING.earlyDrawPly, 20, "the frozen default is never handed out by reference");
  });
});

const NAMES = ["vera_b", "hypermodern_g", "martin_k", "lucena_now", "opposite_sq", "tal_fan_77", "e4_enjoyer", "bishop_pair_bob", "pawnstorm22", "knightrider", "gm_wannabe"];

/** A real-sized row: a cuid ref, a P10 handle, a display name of ≤ 20 characters, two initials. */
function row(rank: number, over: Partial<FinalStandingsRowV1> = {}): FinalStandingsRowV1 {
  const name = `${NAMES[(rank - 1) % NAMES.length]}${rank > NAMES.length ? `_${rank}` : ""}`.slice(0, 20);
  const w = rank % 7;
  const d = rank % 3;
  const l = rank % 5;
  return {
    rank,
    userRef: `cm4${String(rank).padStart(4, "0")}a7rt0q0002ls8d9x0k`,
    username: name,
    displayName: name.replace(/_/g, " "),
    initials: name.slice(0, 2).toUpperCase(),
    rating: 1100 + ((rank * 37) % 900),
    games: w + d + l,
    score: 2 * w + d,
    w,
    d,
    l,
    fire: rank % 4 === 0,
    ...over,
  };
}

const doc = (rows: FinalStandingsRowV1[]) => ({ v: 1, frozenAt: "2026-12-03T18:00:00.000Z", rows });

describe("FinalStandingsV1 (tournaments.finalStandings)", () => {
  it("holds the largest arena (256 real-sized rows) under the cap", () => {
    const rows = Array.from({ length: FINAL_STANDINGS_MAX_ROWS }, (_, i) => row(i + 1));
    const built = buildFinalStandings(doc(rows));
    assert.equal(built.rows.length, 256);
    const size = Buffer.byteLength(JSON.stringify(built));
    assert.ok(size <= FINAL_STANDINGS_MAX_BYTES, `${size} B`);
    assert.ok(size / 256 < 200, `≈ ${Math.round(size / 256)} B per row`);
    assert.ok(size > 40 * 1024, "the plan's 40 KB estimate is below a real 256-row document");
    assert.deepEqual(parseFinalStandings(JSON.parse(JSON.stringify(built))), built);
  });

  it("refuses more than 256 rows", () => {
    const rows = Array.from({ length: FINAL_STANDINGS_MAX_ROWS + 1 }, (_, i) => row(Math.min(i + 1, 256)));
    assert.throws(() => buildFinalStandings(doc(rows)));
  });

  it("every schema-valid document fits the byte cap, so a finalize never fails on size (verify-1 C2)", () => {
    // 256 rows at every field's maximum: 2-byte, 3-byte (CJK), 4-byte (emoji pairs) and escaped (control) names.
    for (const name of ["é".repeat(40), "漢".repeat(40), "😀".repeat(20), "\u0001".repeat(40), '"'.repeat(40)]) {
      const fat = Array.from({ length: 256 }, (_, i) =>
        row(i + 1, { displayName: name, initials: name.slice(0, 2), userRef: "c".repeat(40), username: "u".repeat(20), rating: 4000, w: 9_000, d: 9_000, l: 9_000, games: 27_000, score: 27_000 }),
      );
      const built = buildFinalStandings({ v: 1, frozenAt: "2026-12-31T23:59:59.999+00:00", rows: fat });
      assert.ok(Buffer.byteLength(JSON.stringify(built)) <= FINAL_STANDINGS_MAX_BYTES, name.slice(0, 2));
    }
    assert.ok(FINAL_STANDINGS_MAX_BYTES < 120 * 1024, `${FINAL_STANDINGS_MAX_BYTES} B`);
  });

  it("keeps the D12-13 order (ranks 1..n) and games = w + d + l", () => {
    assert.throws(() => buildFinalStandings(doc([row(2), row(1)])), /rank 2 at position 1/);
    assert.throws(() => buildFinalStandings(doc([row(1), row(3)])), /rank 3 at position 2/);
    assert.throws(() => buildFinalStandings(doc([row(1, { games: 99 })])), /games must equal/);
    assert.equal(parseFinalStandings(doc([row(2)])), null);
    assert.equal(buildFinalStandings(doc([])).rows.length, 0, "an arena nobody played still freezes");
  });

  it("a deleted member is a name snapshot only; the key set is closed (no email, no token)", () => {
    const deleted = row(1, { userRef: null, username: null, displayName: "Deleted player", initials: "DP", rating: null });
    assert.deepEqual(buildFinalStandings(doc([deleted])).rows[0], deleted);
    assert.throws(() => buildFinalStandings(doc([{ ...row(1), email: "a@b.c" } as FinalStandingsRowV1])));
    assert.throws(() => buildFinalStandings({ ...doc([row(1)]), inviteCode: "7Q2K9M4X" }));
    assert.throws(() => buildFinalStandings(doc([row(1, { username: "has space" })])));
    assert.throws(() => buildFinalStandings(doc([row(1, { displayName: "" })])));
    assert.throws(() => buildFinalStandings(doc([row(1, { initials: "ABCD" })])));
    assert.throws(() => buildFinalStandings({ ...doc([row(1)]), frozenAt: "yesterday" }));
  });

  it("reads leniently: null for a missing, legacy or malformed value", () => {
    assert.equal(parseFinalStandings(null), null);
    assert.equal(parseFinalStandings(undefined), null);
    assert.equal(parseFinalStandings({ v: 2, frozenAt: "2026-12-03T18:00:00.000Z", rows: [] }), null);
    assert.equal(parseFinalStandings([{ rank: 1 }]), null);
  });
});

describe("GameMetaV1.clientPairId (games.meta, INT-10)", () => {
  const base: GameMetaV1Input = { v: 1, header: "", prefixSan: [], prefixStartMoveNo: 1, position: null };

  it("keeps the pairing id on a tournament game and omits it elsewhere", () => {
    assert.equal(buildGameMeta({ ...base, clientPairId: "p_7q2k9m4x_000183" }).clientPairId, "p_7q2k9m4x_000183");
    const plain = buildGameMeta(base);
    assert.equal("clientPairId" in plain, false);
    assert.equal(parseGameMeta(base)?.clientPairId, undefined, "legacy rows without the key still read");
  });

  it("refuses an empty or over-long id on write and reads such a row as null", () => {
    assert.throws(() => buildGameMeta({ ...base, clientPairId: "" }));
    assert.throws(() => buildGameMeta({ ...base, clientPairId: "x".repeat(41) }));
    assert.equal(parseGameMeta({ ...base, clientPairId: "x".repeat(41) }), null);
  });
});
