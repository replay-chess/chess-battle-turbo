import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tournamentScoreOf } from "./finish.fragments.p12";

describe("tournamentScoreOf (the finish statement's tournament block, plan §8.5)", () => {
  it("null when the statement scored nothing (no t_meta)", () => {
    assert.equal(tournamentScoreOf({ extra: {} }), null);
    assert.equal(tournamentScoreOf({ extra: { t_meta: null, t_awards: null, t_rows: null } }), null);
  });

  it("parses the json columns: ids as bigints, the UTC timestamp without a zone, awards and rows", () => {
    const out = tournamentScoreOf({
      extra: {
        t_meta: { id: "12", slug: "sunday-fischer-cup-7q2", version: 7, endsAt: "2026-12-06T20:00:00", participantCount: 30 },
        t_awards: [
          { userId: "41", color: "w", pts: 4, onFire: true },
          { userId: "42", color: "b", pts: 0, onFire: false },
        ],
        t_rows: [
          { userId: "41", joinOrder: 3, score: 14, games: 6, w: 5, d: 0, l: 1, streak: 3, fire: true, whiteCount: 3, blackCount: 3, lastOpponentId: "42" },
          { userId: "42", joinOrder: 9, score: 6, games: 5, w: 2, d: 2, l: 1, streak: 0, fire: false, whiteCount: 2, blackCount: 3, lastOpponentId: "41" },
        ],
      },
    });
    assert.ok(out);
    assert.equal(out.tournamentId, 12n);
    assert.equal(out.endsAt?.toISOString(), "2026-12-06T20:00:00.000Z");
    assert.deepEqual(out.awards[0], { userId: 41n, color: "w", points: 4, onFire: true });
    assert.equal(out.rows[1]!.lastOpponentId, 41n);
    assert.equal(out.rows[0]!.joinOrder, 3);
  });

  it("a legacy arena has no slug; a string-encoded json column is read too", () => {
    const out = tournamentScoreOf({ extra: { t_meta: JSON.stringify({ id: "5", slug: null, version: 1, endsAt: null, participantCount: 2 }), t_awards: "[]", t_rows: "[]" } });
    assert.ok(out);
    assert.equal(out.slug, null);
    assert.deepEqual([out.awards, out.rows, out.endsAt], [[], [], null]);
  });
});
