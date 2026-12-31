// TOU-11's frozen rows against the live accounts (verify-2 security 1; lib/data/tournaments.ts `withLivePerson`,
// `resultsOf`): a deleted account's row becomes the deleted person, a renamed member's row carries the new handle, the
// frozen rank, score and counts never move, and a raw read from before the live-handle field (an older cache entry)
// is shown as stored.
import "../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FinalStandingsRowV1 } from "@repo/db/json";
import { resultsOf, withLivePerson } from "./tournaments";

const A = "caaaaaaaaaaaaaaaaaaaaaaa1";
const B = "cbbbbbbbbbbbbbbbbbbbbbbb2";
const rowOf = (rank: number, ref: string | null, username: string | null, displayName: string): FinalStandingsRowV1 => ({
  rank,
  userRef: ref,
  username,
  displayName,
  initials: "XX",
  rating: 1500,
  games: 3,
  score: 6 - rank,
  w: 2,
  d: 0,
  l: 1,
  fire: false,
});

describe("withLivePerson", () => {
  it("a gone account → the deleted person, counts kept", () => {
    const out = withLivePerson(rowOf(1, A, "carol_1", "Carol Pseudo"), { [B]: "bob" });
    assert.deepEqual(out, { ...rowOf(1, null, null, "Deleted player"), initials: "DP", rating: null });
  });
  it("a renamed member → the current handle; an invalid or missing handle → none", () => {
    assert.equal(withLivePerson(rowOf(2, B, "old_bob", "Bob"), { [B]: "new_bob" }).username, "new_bob");
    assert.equal(withLivePerson(rowOf(2, B, "old_bob", "Bob"), { [B]: null }).username, null);
    assert.equal(withLivePerson(rowOf(2, B, "old_bob", "Bob"), { [B]: "bad handle!" }).username, null);
    assert.equal(withLivePerson(rowOf(2, B, "old_bob", "Bob"), { [B]: "new_bob" }).displayName, "Bob", "the frozen name stays");
  });
  it("a stored deleted row and an old cache entry (no live map) are shown as stored", () => {
    const deleted = rowOf(3, null, null, "Deleted player");
    assert.deepEqual(withLivePerson(deleted, {}), deleted);
    const r = rowOf(1, A, "carol_1", "Carol");
    assert.deepEqual(withLivePerson(r, undefined), r);
  });
});

describe("resultsOf", () => {
  it("applies the live accounts to the podium and the standings alike", () => {
    const raw = {
      slug: "october-kasparov-open-6tt",
      name: "October Kasparov Open",
      status: "COMPLETED",
      completedAtMs: Date.parse("2026-10-30T20:00:00Z"),
      initialSeconds: 300,
      incrementSeconds: 3,
      finalStandings: { v: 1, frozenAt: "2026-10-30T20:00:00.000Z", rows: [rowOf(1, A, "carol_1", "Carol"), rowOf(2, B, "bob", "Bob")] },
      liveHandles: { [B]: "bob" },
    };
    const out = resultsOf(raw);
    assert.ok(out && out !== "not_finished");
    assert.equal(out.podium[0]!.player.ref, null);
    assert.equal(out.podium[0]!.player.displayName, "Deleted player");
    assert.equal(out.standings[0]!.rank, 1);
    assert.equal(out.standings[1]!.player.username, "bob");
  });
});
