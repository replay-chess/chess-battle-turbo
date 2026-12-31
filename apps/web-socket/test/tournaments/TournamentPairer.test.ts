// The arena pairer (phase-12 plan §8.2, §12.1 TournamentPairer row) on a fake clock, with INT-10 as a recording stub.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { PairingResult, PairingsBody } from "@repo/contracts/internal/tournaments";
import type { SearchEndedReason } from "@repo/contracts/socket/tournament";
import { createMemoryMetrics, SILENT_LOGGER } from "../../src/ports";
import { TournamentPairer, ratingWindow, type NewEntry, type PlannedPair, type PoolEntry } from "../../src/tournaments/TournamentPairer";
import { FakeClock, settle, transportError } from "./support";

interface Harness {
  clock: FakeClock;
  pairer: TournamentPairer;
  calls: PairingsBody["pairs"][];
  paired: PlannedPair[];
  ended: { ref: string; reason: SearchEndedReason }[];
  plan: { next: ((pairs: PairingsBody["pairs"]) => PairingResult[] | Error) | null };
  endsAt: { at: number | null };
  paused: { reason: SearchEndedReason | null };
  culprit: { refs: string[] };
}

function harness(opts: { batch?: number; random?: () => number; graceMs?: number } = {}): Harness {
  const clock = new FakeClock();
  const h: Harness = {
    clock,
    pairer: null as unknown as TournamentPairer,
    calls: [],
    paired: [],
    ended: [],
    plan: { next: null },
    endsAt: { at: clock.now() + 3_600_000 },
    paused: { reason: null },
    culprit: { refs: [] },
  };
  let n = 0;
  h.pairer = new TournamentPairer({
    slug: "test-arena",
    clock,
    timing: { pairTickMs: 1_000, pairBatch: opts.batch ?? 8, poolGraceMs: opts.graceMs ?? 10_000, retryBaseMs: 1_000, retryMaxMs: 60_000 },
    endsAt: () => h.endsAt.at,
    paused: () => h.paused.reason,
    pairings: async (pairs) => {
      h.calls.push(pairs);
      const planned = h.plan.next?.(pairs);
      if (planned instanceof Error) throw planned;
      if (planned) return planned;
      return pairs.map((p) => ({ clientPairId: p.clientPairId, ok: true as const, game: {} as never }));
    },
    culprits: () => h.culprit.refs,
    onPaired: (pair) => h.paired.push(pair),
    onEnded: (e, reason) => h.ended.push({ ref: e.userRef, reason }),
    random: opts.random ?? (() => 0.9),
    newPairId: () => `pair-${String(++n).padStart(6, "0")}`,
    metrics: createMemoryMetrics(),
    log: SILENT_LOGGER,
  });
  return h;
}

function entry(userRef: string, rating: number, patch: Partial<NewEntry> = {}): NewEntry {
  return { userRef, rating, whiteCount: 0, blackCount: 0, lastOpponentRef: null, blocked: new Set(), ...patch };
}

function plan(h: Harness, entries: NewEntry[], since: number[]): PlannedPair[] {
  entries.forEach((e, i) => h.pairer.enter({ ...e, since: since[i]! }));
  return h.pairer.plan(h.clock.now());
}

describe("rating window (plan §8.2)", () => {
  test("100 at 0 s, +25 every 3 s, capped at 800", () => {
    assert.deepEqual([0, 2, 3, 6, 90, 400].map(ratingWindow), [100, 100, 125, 150, 800, 800]);
    assert.equal(ratingWindow(81), 775);
    assert.equal(ratingWindow(84), 800);
  });
});

describe("TournamentPairer.plan", () => {
  test("longest wait first, nearest rating chosen, ties → longest wait", () => {
    const h = harness();
    const now = h.clock.now();
    const pairs = plan(
      h,
      [entry("a", 1500), entry("b", 1590), entry("c", 1520), entry("d", 1520)],
      [now - 30_000, now - 20_000, now - 10_000, now - 12_000],
    );
    // a (longest) → c/d both 20 away: d waited longer. b is left alone with c (|Δ| 70 ≤ window).
    assert.deepEqual(pairs.map((p) => [p.white.userRef, p.black.userRef].sort()), [["a", "d"], ["b", "c"]]);
  });

  test("the window grows with the longer wait of the two", () => {
    const h = harness();
    const now = h.clock.now();
    assert.equal(plan(h, [entry("a", 1500), entry("b", 1630)], [now - 2_000, now - 1_000]).length, 0, "130 > 100 at 2 s");
    const h2 = harness();
    const n2 = h2.clock.now();
    assert.equal(plan(h2, [entry("a", 1500), entry("b", 1630)], [n2 - 6_000, n2 - 1_000]).length, 1, "130 ≤ 150 at 6 s");
  });

  test("no immediate rematch, unless both waited ≥ 15 s and nobody else fits", () => {
    const h = harness();
    const now = h.clock.now();
    const pairs = plan(
      h,
      [entry("a", 1500, { lastOpponentRef: "b" }), entry("b", 1500, { lastOpponentRef: "a" }), entry("c", 1560)],
      [now - 20_000, now - 20_000, now - 1_000],
    );
    assert.deepEqual(pairs.map((p) => [p.white.userRef, p.black.userRef].sort()), [["a", "c"]], "another candidate exists");

    const h2 = harness();
    const n2 = h2.clock.now();
    assert.equal(plan(h2, [entry("a", 1500, { lastOpponentRef: "b" }), entry("b", 1500)], [n2 - 14_000, n2 - 20_000]).length, 0, "14 s: still waits");
    const h3 = harness();
    const n3 = h3.clock.now();
    assert.equal(plan(h3, [entry("a", 1500, { lastOpponentRef: "b" }), entry("b", 1500)], [n3 - 15_000, n3 - 20_000]).length, 1, "both ≥ 15 s: the stall exception");
  });

  test("blocks in both directions are never paired", () => {
    for (const [a, b] of [
      [entry("a", 1500, { blocked: new Set(["b"]) }), entry("b", 1500)],
      [entry("a", 1500), entry("b", 1500, { blocked: new Set(["a"]) })],
    ] as const) {
      const h = harness();
      const now = h.clock.now();
      assert.equal(plan(h, [a, b], [now - 60_000, now - 60_000]).length, 0);
    }
  });

  test("colour balance: the larger (white − black) gets Black; equal → the seeded random", () => {
    const h = harness();
    const now = h.clock.now();
    const [p] = plan(h, [entry("a", 1500, { whiteCount: 3, blackCount: 1 }), entry("b", 1500, { whiteCount: 1, blackCount: 1 })], [now - 5_000, now - 4_000]);
    assert.deepEqual([p!.white.userRef, p!.black.userRef], ["b", "a"]);
    const low = harness({ random: () => 0.1 });
    const nl = low.clock.now();
    const [q] = plan(low, [entry("a", 1500), entry("b", 1500)], [nl - 5_000, nl - 4_000]);
    assert.deepEqual([q!.white.userRef, q!.black.userRef], ["b", "a"], "random < 0.5: the first gets Black");
    const high = harness({ random: () => 0.9 });
    const nh = high.clock.now();
    const [r] = plan(high, [entry("a", 1500), entry("b", 1500)], [nh - 5_000, nh - 4_000]);
    assert.deepEqual([r!.white.userRef, r!.black.userRef], ["a", "b"]);
  });

  test("odd player out keeps searching", () => {
    const h = harness();
    const now = h.clock.now();
    const pairs = plan(h, [entry("a", 1500), entry("b", 1510), entry("c", 1505)], [now - 9_000, now - 8_000, now - 7_000]);
    assert.equal(pairs.length, 1);
  });
});

describe("TournamentPairer pool and INT-10", () => {
  test("a second tab's find_match returns the same since", async () => {
    const h = harness();
    const since = h.pairer.enter(entry("a", 1500));
    await h.clock.advance(3_000);
    assert.equal(h.pairer.enter(entry("a", 1500)), since);
    assert.equal(h.pairer.size, 1);
    assert.equal(h.calls.length, 0, "one searcher: no INT-10 call");
  });

  test("a new search pairs at once (no wait for the tick)", async () => {
    const h = harness();
    h.pairer.enter(entry("a", 1500));
    h.pairer.enter(entry("b", 1510));
    await h.clock.advance(0);
    assert.equal(h.calls.length, 1);
    assert.equal(h.paired.length, 1);
    assert.equal(h.pairer.size, 0);
  });

  test("10 s disconnect grace: dropped after the grace, kept when the member comes back", async () => {
    const h = harness({ graceMs: 10_000 });
    h.pairer.enter(entry("a", 1500));
    h.pairer.enter(entry("far", 2600));
    h.pairer.disconnected("a");
    await h.clock.advance(9_000);
    assert.ok(h.pairer.entry("a"), "inside the grace");
    h.pairer.reconnected("a");
    await h.clock.advance(5_000);
    assert.ok(h.pairer.entry("a"), "back: kept");
    h.pairer.disconnected("a");
    await h.clock.advance(11_000);
    assert.equal(h.pairer.entry("a"), null, "gone after the grace");
  });

  test("nothing pairs at or after endsAt: every search ends with `ended`", async () => {
    const h = harness();
    h.endsAt.at = h.clock.now() + 500;
    h.pairer.enter(entry("a", 1500));
    h.pairer.enter(entry("b", 2500));
    await h.clock.advance(1_000);
    assert.equal(h.calls.length, 0);
    assert.deepEqual(h.ended.map((e) => e.reason), ["ended", "ended"]);
  });

  test("9 pairs → 2 INT-10 calls (batch of 8)", async () => {
    const h = harness();
    for (let i = 0; i < 18; i++) h.pairer.enter(entry(`p${String(i).padStart(2, "0")}`, 1500 + i));
    await h.clock.advance(0);
    assert.deepEqual(h.calls.map((c) => c.length), [8, 1]);
    assert.equal(h.paired.length, 9);
  });

  test("a partial refusal (in_game / not_member): the named player leaves, the other keeps the original since", async () => {
    for (const code of ["in_game", "not_member", "not_participant"] as const) {
      const h = harness();
      const sinceA = h.pairer.enter(entry("a", 1500));
      await h.clock.advance(2_000);
      h.culprit.refs = ["b"];
      h.plan.next = (pairs) => pairs.map((p) => ({ clientPairId: p.clientPairId, ok: false as const, code }));
      h.pairer.enter(entry("b", 1500));
      await h.clock.advance(0);
      assert.deepEqual(h.ended, [{ ref: "b", reason: "removed" }], code);
      const a: PoolEntry | null = h.pairer.entry("a");
      assert.ok(a && !a.pairing, `${code}: a returns to the pool`);
      assert.equal(a.since, sinceA, "with the original since");
    }
  });

  test("`ended` from INT-10 clears the pool", async () => {
    const h = harness();
    h.plan.next = (pairs) => pairs.map((p) => ({ clientPairId: p.clientPairId, ok: false as const, code: "ended" as const }));
    h.pairer.enter(entry("a", 1500));
    h.pairer.enter(entry("b", 1500));
    h.pairer.enter(entry("c", 2700));
    await h.clock.advance(0);
    assert.equal(h.pairer.size, 0);
    assert.deepEqual(h.ended.map((e) => e.reason).sort(), ["ended", "ended", "ended"]);
  });

  test("a transport failure retries with the same clientPairId; the entries stay locked meanwhile", async () => {
    const h = harness();
    let failures = 2;
    h.plan.next = () => (failures-- > 0 ? transportError() : null as never);
    h.pairer.enter(entry("a", 1500));
    h.pairer.enter(entry("b", 1500));
    await h.clock.advance(0);
    assert.equal(h.calls.length, 1);
    assert.equal(h.pairer.entry("a")?.pairing, true, "locked while the outcome is unknown");
    await h.clock.advance(1_000); // retry 1 after 1 s
    await h.clock.advance(2_000); // retry 2 after 2 s
    assert.equal(h.calls.length, 3);
    assert.deepEqual(new Set(h.calls.map((c) => c[0]!.clientPairId)).size, 1, "the same clientPairId every time");
    assert.equal(h.paired.length, 1);
  });

  test("a cancel during the INT-10 call removes the entry if no game came of it", async () => {
    const h = harness();
    h.plan.next = (pairs) => pairs.map((p) => ({ clientPairId: p.clientPairId, ok: false as const, code: "in_game" as const }));
    h.culprit.refs = ["b"];
    h.pairer.enter(entry("a", 1500));
    h.pairer.enter(entry("b", 1500));
    // The tick runs on the next timer turn; cancel while the call is pending.
    const pending = h.clock.advance(0);
    h.pairer.leave("a");
    await pending;
    await settle();
    assert.equal(h.pairer.entry("a"), null);
  });

  test("a maintenance pause ends every search with `maintenance`", async () => {
    const h = harness();
    h.pairer.enter(entry("a", 1500));
    h.pairer.enter(entry("b", 2500));
    h.paused.reason = "maintenance";
    await h.clock.advance(1_000);
    assert.deepEqual(h.ended.map((e) => e.reason), ["maintenance", "maintenance"]);
    assert.equal(h.calls.length, 0);
  });
});
