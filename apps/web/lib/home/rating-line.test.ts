// Home's rating lines (phase-09 plan 4.9, R27; V3Home "Blitz 1184" and "Blitz 1176 → 1184 since Monday"). Pure: the
// effective ratings come in as the viewer statement gives them, the week rows as the widened (h3) read returns them.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HomeRatingLabel } from "@repo/contracts/http/home";
import type { EffectiveRating } from "@repo/game-core/rating/seed";
import { homeRatingLabel, weekRatingLine, type WeekGameRow } from "./rating-line";

const MONDAY = new Date("2026-11-16T04:00:00.000Z");
const at = (iso: string) => new Date(iso);

function eff(pool: EffectiveRating["pool"], rating: number, games: number, source: EffectiveRating["source"] = "row"): EffectiveRating {
  return { pool, rating, rd: 80, volatility: 0.06, games, peak: null, seededFrom: null, updatedAt: null, source };
}
const DEFAULTS = (["BULLET", "BLITZ", "RAPID"] as const).map((p) => eff(p, 1500, 0, "default"));

// The design member: Blitz 1184 (42 games), Rapid 1231 (12), Bullet 1102 (3); five rated Blitz games since Monday.
const MEMBER = [eff("BULLET", 1102, 3), eff("BLITZ", 1184.4, 42), eff("RAPID", 1231, 12)];
const WEEK: WeekGameRow[] = [
  { endedAt: at("2026-11-19T18:00:00.000Z"), rated: true, timeClass: "BLITZ", ratingBefore: 1187 },
  { endedAt: at("2026-11-19T17:00:00.000Z"), rated: false, timeClass: "BLITZ", ratingBefore: null },
  { endedAt: at("2026-11-18T18:00:00.000Z"), rated: true, timeClass: "RAPID", ratingBefore: 1225 },
  { endedAt: at("2026-11-17T20:00:00.000Z"), rated: true, timeClass: "BLITZ", ratingBefore: 1182 },
  { endedAt: at("2026-11-16T09:00:00.000Z"), rated: true, timeClass: "BLITZ", ratingBefore: 1176 },
  { endedAt: at("2026-11-16T03:59:59.999Z"), rated: true, timeClass: "BLITZ", ratingBefore: 1150 },
  { endedAt: "2026-11-16T05:00:00.000Z", rated: null, timeClass: null, ratingBefore: null },
];

describe("homeRatingLabel (plan 4.9 Home header and This week)", () => {
  it("the design member: 'Blitz 1184' and 'Blitz 1176 → 1184 since Monday'", () => {
    const label = homeRatingLabel(MEMBER, WEEK, MONDAY);
    assert.deepEqual(label, { headline: "Blitz 1184", week: "Blitz 1176 → 1184 since Monday" });
    assert.equal(HomeRatingLabel.safeParse(label).success, true);
  });

  it("no rated game of the headline pool this week → week null; nothing known → the label is null", () => {
    assert.deepEqual(homeRatingLabel(MEMBER, WEEK.filter((r) => r.timeClass !== "BLITZ"), MONDAY), { headline: "Blitz 1184", week: null });
    assert.deepEqual(homeRatingLabel(MEMBER, [], MONDAY), { headline: "Blitz 1184", week: null });
    assert.equal(homeRatingLabel(DEFAULTS, WEEK, MONDAY), null);
  });

  it("provisional pools read '?' in the headline; seeds count with 0 games; CLASSICAL rows count as Rapid", () => {
    const fresh = [eff("BULLET", 1500, 0, "default"), eff("BLITZ", 1500, 0, "default"), eff("RAPID", 1320, 2)];
    const rows: WeekGameRow[] = [
      { endedAt: at("2026-11-17T10:00:00.000Z"), rated: true, timeClass: "CLASSICAL", ratingBefore: 1300 },
      { endedAt: at("2026-11-18T10:00:00.000Z"), rated: true, timeClass: "RAPID", ratingBefore: 1311 },
    ];
    assert.deepEqual(homeRatingLabel(fresh, rows, MONDAY), { headline: "Rapid 1320?", week: "Rapid 1300 → 1320 since Monday" });
    const seeded = [eff("BULLET", 1102, 0, "seed"), eff("BLITZ", 1184, 0, "seed"), eff("RAPID", 1320, 0, "seed")];
    assert.deepEqual(homeRatingLabel(seeded, [], MONDAY), { headline: "Blitz 1184?", week: null });
  });

  it("weekRatingLine ignores unrated, legacy and pre-week rows, whatever the row order", () => {
    assert.equal(weekRatingLine("BLITZ", 1184.4, [...WEEK].reverse(), MONDAY), "Blitz 1176 → 1184 since Monday");
    assert.equal(weekRatingLine("BULLET", 1102, WEEK, MONDAY), null);
  });
});
