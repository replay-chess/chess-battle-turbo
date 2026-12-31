// Pure parts of backfill B7 (phase-12 plan §6.6): the slug / invite-code assignment with collisions, the
// FinalStandingsV1 rows (a deleted member keeps only the name snapshot), initials, the unique-violation detector.
// The statements themselves run against a real Postgres in ./tournaments.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FinalStandingsRowV1 } from "@repo/db/json";
import { INVITE_CODE_RE, slugFor } from "@repo/domain/tournaments";
import { assignIdentifiers, initialsOf, isUniqueViolation, standingsRows, verifyFailuresOf } from "./tournaments";

const row = (id: number, name: string, slug: string | null = null, inviteCode: string | null = null) => ({
  id: BigInt(id),
  name,
  ref: `cb7ref${id}`.padEnd(25, "0"),
  slug,
  inviteCode,
});

describe("B7 identifiers", () => {
  it("a missing slug is slugFor(name, referenceId) and a missing code is a fresh Crockford code; present ones are kept", () => {
    const rows = [row(1, "Sunday Fischer Cup"), row(2, "Kept", "kept-abc", "ABCDEFGH")];
    const out = assignIdentifiers(rows, { slugs: new Set(), codes: new Set() }, 0);
    assert.equal(out.get(1n)!.slug, slugFor("Sunday Fischer Cup", rows[0]!.ref, 0));
    assert.match(out.get(1n)!.slug!, /^sunday-fischer-cup-[0-9a-hjkmnp-tv-z]{3}$/);
    assert.match(out.get(1n)!.inviteCode!, INVITE_CODE_RE);
    assert.deepEqual(out.get(2n), { slug: null, inviteCode: null });
  });

  it("a taken slug moves to the next attempt; two rows of a batch never share a slug or a code", () => {
    const a = row(1, "Legacy Arena");
    const first = slugFor("Legacy Arena", a.ref, 0);
    const out = assignIdentifiers([a], { slugs: new Set([first]), codes: new Set() }, 0);
    assert.equal(out.get(1n)!.slug, slugFor("Legacy Arena", a.ref, 1));
    // Same name and the same ref seed twice (worst case): the second row takes attempt 1.
    const twins = assignIdentifiers([a, { ...a, id: 2n }], { slugs: new Set(), codes: new Set() }, 0);
    assert.notEqual(twins.get(1n)!.slug, twins.get(2n)!.slug);
    let n = 0;
    const draws = ["AAAAAAAA", "AAAAAAAA", "BBBBBBBB"];
    const codes = assignIdentifiers([row(3, "x"), row(4, "y")], { slugs: new Set(), codes: new Set() }, 0, () => draws[n++]!);
    assert.deepEqual([codes.get(3n)!.inviteCode, codes.get(4n)!.inviteCode], ["AAAAAAAA", "BBBBBBBB"]);
    let m = 0;
    const taken = assignIdentifiers([row(5, "z")], { slugs: new Set(), codes: new Set(["AAAAAAAA"]) }, 0, () => ["AAAAAAAA", "CCCCCCCC"][m++]!);
    assert.equal(taken.get(5n)!.inviteCode, "CCCCCCCC");
  });

  it("the retry attempt shifts every slug (a unique violation retries the batch with attempt + 1)", () => {
    const a = row(1, "Legacy Arena");
    assert.equal(assignIdentifiers([a], { slugs: new Set(), codes: new Set() }, 2).get(1n)!.slug, slugFor("Legacy Arena", a.ref, 2));
  });

  it("isUniqueViolation: Prisma P2002, raw 23505, the driver message; nothing else", () => {
    assert.ok(isUniqueViolation({ code: "P2002" }));
    assert.ok(isUniqueViolation({ code: "P2010", meta: { code: "23505" } }));
    assert.ok(isUniqueViolation(new Error('duplicate key value violates unique constraint "tournaments_slug_key"')));
    assert.ok(!isUniqueViolation(new Error("deadlock detected")));
    assert.ok(!isUniqueViolation(null));
  });
});

describe("B7 final standings rows", () => {
  const base = { id: 1n, ref: "cuserref00000000000000001", username: "vera_b", displayName: "vera_b", name: "Vera B", score: 4, gamesPlayed: 2,
    joinOrder: 1, wins: 2, draws: 0, losses: 0, fire: true, rating: 1250.4, rank: 1, userId: 7n };

  it("rows validate as FinalStandingsRowV1; a deleted member is the name snapshot or 'Deleted player'", () => {
    const rows = standingsRows([
      base,
      { ...base, id: 2n, rank: 2, userId: null, ref: "cgone00000000000000000001", username: "gone_user", displayName: "Old Name", fire: false },
      { ...base, id: 3n, rank: 3, userId: null, ref: null, username: null, displayName: null, name: null, fire: false },
      { ...base, id: 4n, rank: 4, username: "bad name!", rating: null },
    ]);
    for (const r of rows) FinalStandingsRowV1.parse(r);
    assert.deepEqual([rows[0]!.userRef, rows[0]!.username, rows[0]!.initials, rows[0]!.rating], [base.ref, "vera_b", "VB", 1250]);
    assert.deepEqual([rows[1]!.userRef, rows[1]!.username, rows[1]!.displayName], [null, null, "Old Name"]);
    assert.deepEqual([rows[2]!.displayName, rows[2]!.initials], ["Deleted player", "DP"]);
    assert.equal(rows[3]!.username, null, "a handle that fails the username rule is left out");
    assert.equal(rows[3]!.rating, null);
  });

  it("at most 256 rows", () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ ...base, id: BigInt(i + 1), rank: i + 1 }));
    assert.equal(standingsRows(many).length, 256);
  });

  it("initials: first letters of the first two words, else the first two letters", () => {
    assert.equal(initialsOf("vera_b"), "VB");
    assert.equal(initialsOf("José Raúl"), "JR");
    assert.equal(initialsOf("knightrider"), "KN");
    assert.equal(initialsOf("e4_enjoyer"), "EE");
    assert.equal(initialsOf("___"), "?");
  });

  it("verifyFailuresOf sums every check", () => {
    assert.equal(verifyFailuresOf({ slugNull: 1, joinOrderNull: 2, joinOrderDuplicate: 0, countMismatch: 0, completedNotFinal: 3, rankMismatch: 0,
      pointsOrderMismatch: 0, scoreMismatch: 2, lifecycleNull: 0, positionMissing: 1, gamesUnscored: 0 }), 9);
  });
});
