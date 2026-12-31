import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Chess } from "chess.js";
import {
  DECORATIVE_FEN,
  evaluateMilestones,
  MILESTONE_KINDS,
  nextGoals,
  RATING_PEAK_MIN_GAMES,
  RATING_PEAK_STEP,
  upsertDecision,
  type MilestoneEvaluation,
  type MilestoneInputs,
  type StoredMilestone,
} from "./definitions";

const now = new Date("2026-12-02T10:00:00Z");
const base: MilestoneInputs = {
  reviewedGames: 0,
  ratings: [],
  dayStreakBest: 0,
  bankFixed: 0,
  legendMates: [],
  legendSets: [],
  podiums: null,
};
const find = (rows: MilestoneEvaluation[], kind: string, key = "") => rows.find((r) => r.kind === kind && r.key === key);

/** Applies the upsert decisions to a stored map, as the worker's `ON CONFLICT` statement does; returns the toasts. */
function persist(store: Map<string, StoredMilestone>, rows: MilestoneEvaluation[], at: Date): string[] {
  const toasts: string[] = [];
  for (const row of rows) {
    const id = `${row.kind}:${row.key}`;
    const stored = store.get(id) ?? null;
    const d = upsertDecision(stored, row);
    if (!d.write) continue;
    const notifiedAt = d.notify ? at : d.resetNotified ? null : (stored?.notifiedAt ?? null);
    store.set(id, { kind: row.kind, key: row.key, progress: row.progress, achievedAt: d.achievedAt, notifiedAt, meta: row.meta });
    if (d.notify) toasts.push(id);
  }
  return toasts;
}

describe("catalogue v1 (§8.9)", () => {
  it("has the eight kinds, TOURNAMENT_PODIUM included", () => {
    assert.deepEqual([...MILESTONE_KINDS], [
      "FIRST_REVIEW",
      "REVIEWS_100",
      "RATING_PEAK",
      "STREAK_7",
      "BANK_FIXED_50",
      "MATE_LIKE_LEGEND",
      "LEGEND_SET",
      "TOURNAMENT_PODIUM",
    ]);
  });

  it("every decorative mini-board position is legal (§12.7); the legend mate is a mate", () => {
    for (const kind of MILESTONE_KINDS) {
      const fen = DECORATIVE_FEN[kind];
      assert.doesNotThrow(() => new Chess(fen), kind);
      assert.equal(new Chess(fen).fen(), fen, kind);
    }
    assert.equal(new Chess(DECORATIVE_FEN.MATE_LIKE_LEGEND).isCheckmate(), true);
  });
});

describe("evaluators over fixture inputs", () => {
  it("review counts: first review at 1, the hundred as progress", () => {
    const rows = evaluateMilestones({ ...base, reviewedGames: 37 }, [], now);
    assert.deepEqual(
      [find(rows, "FIRST_REVIEW")!.progress, find(rows, "FIRST_REVIEW")!.achievedAt, find(rows, "REVIEWS_100")!.progress, find(rows, "REVIEWS_100")!.achievedAt],
      [1, now, 37, null],
    );
    assert.equal(find(evaluateMilestones({ ...base, reviewedGames: 140 }, [], now), "REVIEWS_100")!.progress, 100);
    assert.equal(find(evaluateMilestones(base, [], now), "FIRST_REVIEW")!.achievedAt, null);
  });

  it("streak and bank thresholds", () => {
    const rows = evaluateMilestones({ ...base, dayStreakBest: 7, bankFixed: 49 }, [], now);
    assert.equal(find(rows, "STREAK_7")!.achievedAt, now);
    assert.deepEqual([find(rows, "BANK_FIXED_50")!.progress, find(rows, "BANK_FIXED_50")!.achievedAt], [49, null]);
    assert.equal(find(evaluateMilestones({ ...base, bankFixed: 50 }, [], now), "BANK_FIXED_50")!.achievedAt, now);
  });

  it("rating peak: first award after 5 rated games, titled with the pool and the peak", () => {
    const peakAt = new Date("2026-11-30T18:00:00Z");
    const early = evaluateMilestones({ ...base, ratings: [{ pool: "blitz", peak: 1240, peakAt, games: RATING_PEAK_MIN_GAMES - 1 }] }, [], now);
    assert.deepEqual([find(early, "RATING_PEAK", "blitz")!.progress, find(early, "RATING_PEAK", "blitz")!.achievedAt], [0, null]);
    const rows = evaluateMilestones({ ...base, ratings: [{ pool: "blitz", peak: 1240, peakAt, games: RATING_PEAK_MIN_GAMES }] }, [], now);
    const r = find(rows, "RATING_PEAK", "blitz")!;
    assert.deepEqual([r.title, r.achievedAt, r.meta], ["New blitz high: 1240", peakAt, { peak: 1240, games: 5 }]);
  });

  it("legend mates and legend sets", () => {
    const rows = evaluateMilestones(
      {
        ...base,
        legendMates: [{ legendSlug: "morphy", legendName: "Morphy", gameRef: "g_1", fen: DECORATIVE_FEN.MATE_LIKE_LEGEND, at: now }],
        legendSets: [
          { legendSlug: "morphy", legendName: "Morphy", played: 3, total: 5, lastFen: null, lastAt: now },
          { legendSlug: "tal", legendName: "Tal", played: 4, total: 4, lastFen: null, lastAt: new Date("2026-12-01T00:00:00Z") },
          { legendSlug: "capablanca", legendName: "Capablanca", played: 0, total: 6, lastFen: null, lastAt: null },
          { legendSlug: "paul-morphy", legendName: "Paul Morphy", played: 1, total: 1, lastFen: null, lastAt: now },
        ],
      },
      [],
      now,
    );
    // verify-1 UI 11: a one-position set reads as one position.
    assert.equal(find(rows, "LEGEND_SET", "paul-morphy")!.title, "Play the Paul Morphy position");
    assert.deepEqual([find(rows, "MATE_LIKE_LEGEND", "morphy")!.title, find(rows, "MATE_LIKE_LEGEND", "morphy")!.href], ["Mate like Morphy", "/review/g_1"]);
    assert.deepEqual([find(rows, "LEGEND_SET", "morphy")!.title, find(rows, "LEGEND_SET", "morphy")!.progress, find(rows, "LEGEND_SET", "morphy")!.achievedAt], ["Play all 5 Morphy positions", 3, null]);
    assert.equal(find(rows, "LEGEND_SET", "tal")!.achievedAt?.toISOString(), "2026-12-01T00:00:00.000Z");
    assert.equal(find(rows, "LEGEND_SET", "capablanca"), undefined);
  });

  it("tournament podium: skipped while the source is missing; ranks 1-3 only, keyed by the tournament reference", () => {
    assert.equal(evaluateMilestones(base, [], now).some((r) => r.kind === "TOURNAMENT_PODIUM"), false);
    const rows = evaluateMilestones(
      {
        ...base,
        podiums: [
          { tournamentKey: "t_abc", tournamentName: "Sunday Blitz", rank: 2, at: now },
          { tournamentKey: "t_def", tournamentName: "Monday Rapid", rank: 4, at: now },
        ],
      },
      [],
      now,
    );
    const p = rows.filter((r) => r.kind === "TOURNAMENT_PODIUM");
    assert.equal(p.length, 1);
    assert.deepEqual([p[0]!.key, p[0]!.title, p[0]!.href, p[0]!.meta], ["t_abc", "Top 3 in Sunday Blitz", "/tournament/t_abc", { rank: 2 }]);
    // P12 (phase-12 plan §8.7): with the slug, the results page; with position 0, its board (the key stays the reference).
    const fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
    const v3 = evaluateMilestones({ ...base, podiums: [{ tournamentKey: "t_ghi", tournamentName: "Friday Arena", rank: 1, at: now, slug: "friday-arena-x1y", fen }] }, [], now).find(
      (r) => r.kind === "TOURNAMENT_PODIUM",
    )!;
    assert.deepEqual([v3.key, v3.href, v3.fen], ["t_ghi", "/t/friday-arena-x1y/results", fen]);
  });
});

describe("idempotent upsert (§8.9)", () => {
  it("an award happens once: the second evaluation writes nothing and toasts nothing", () => {
    const store = new Map<string, StoredMilestone>();
    const inputs = { ...base, reviewedGames: 1, dayStreakBest: 7 };
    assert.deepEqual(persist(store, evaluateMilestones(inputs, [], now), now).sort(), ["FIRST_REVIEW:", "STREAK_7:"]);
    const later = new Date(now.getTime() + 3_600_000);
    assert.deepEqual(persist(store, evaluateMilestones(inputs, [...store.values()], later), later), []);
    assert.equal(store.get("FIRST_REVIEW:")!.achievedAt, now);
  });

  it("progress moves without a toast; reaching the target toasts once", () => {
    const store = new Map<string, StoredMilestone>();
    persist(store, evaluateMilestones({ ...base, bankFixed: 10 }, [], now), now);
    assert.deepEqual(persist(store, evaluateMilestones({ ...base, bankFixed: 20 }, [...store.values()], now), now), []);
    assert.equal(store.get("BANK_FIXED_50:")!.progress, 20);
    assert.deepEqual(persist(store, evaluateMilestones({ ...base, bankFixed: 50 }, [...store.values()], now), now), ["BANK_FIXED_50:"]);
    assert.deepEqual(persist(store, evaluateMilestones({ ...base, bankFixed: 55 }, [...store.values()], now), now), []);
  });

  it("an achievement already notified (e.g. by a backstop run) is not toasted again", () => {
    const stored: StoredMilestone = { kind: "STREAK_7", key: "", progress: 6, achievedAt: null, notifiedAt: now, meta: null };
    const next = find(evaluateMilestones({ ...base, dayStreakBest: 7 }, [], now), "STREAK_7")!;
    assert.deepEqual(upsertDecision(stored, next), { write: true, achievedAt: now, notify: false, resetNotified: false });
  });

  it(`rating peak is re-awarded only when it rose ≥ ${RATING_PEAK_STEP} over ≥ ${RATING_PEAK_MIN_GAMES} more games`, () => {
    const store = new Map<string, StoredMilestone>();
    const rating = (peak: number, games: number) => ({ ...base, ratings: [{ pool: "rapid", peak, peakAt: null, games }] });
    assert.deepEqual(persist(store, evaluateMilestones(rating(1300, 5), [], now), now), ["RATING_PEAK:rapid"]);
    // +9 points, or +10 points after only 4 more games: no new award.
    assert.deepEqual(persist(store, evaluateMilestones(rating(1309, 12), [...store.values()], now), now), []);
    assert.deepEqual(persist(store, evaluateMilestones(rating(1310, 9), [...store.values()], now), now), []);
    assert.equal(store.get("RATING_PEAK:rapid")!.meta!.peak, 1300);
    // +10 points over 5 more games: re-awarded, title and time updated, announced again.
    const later = new Date(now.getTime() + 86_400_000);
    const rows = evaluateMilestones(rating(1310, 10), [...store.values()], later);
    assert.equal(find(rows, "RATING_PEAK", "rapid")!.title, "New rapid high: 1310");
    assert.deepEqual(persist(store, rows, later), ["RATING_PEAK:rapid"]);
    assert.deepEqual([store.get("RATING_PEAK:rapid")!.achievedAt, store.get("RATING_PEAK:rapid")!.meta], [later, { peak: 1310, games: 10 }]);
    assert.deepEqual(persist(store, evaluateMilestones(rating(1310, 11), [...store.values()], later), later), []);
  });
});

describe("NEXT goals", () => {
  it("the two unachieved goals closest to done; ties in catalogue order", () => {
    const rows = evaluateMilestones({ ...base, reviewedGames: 60, dayStreakBest: 3, bankFixed: 30 }, [], now);
    // REVIEWS_100 0.6, BANK_FIXED_50 0.6, STREAK_7 0.43; FIRST_REVIEW is achieved.
    assert.deepEqual(nextGoals(rows).map((r) => r.kind), ["REVIEWS_100", "BANK_FIXED_50"]);
    assert.deepEqual(nextGoals(rows, 3).map((r) => r.kind), ["REVIEWS_100", "BANK_FIXED_50", "STREAK_7"]);
    assert.deepEqual(nextGoals([]), []);
  });
});
