// The pairing tick (phase-09 plan 8.2.4, 12.1), including the property test over 1,000 random buckets.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mulberry32 } from "../bot/strength";
import { TC_PRESET_KEYS, type TcPreset } from "../rules/timeClass";
import { bucketKey, groupOf } from "./bucket-key";
import { assignColors, colorsCompatible } from "./colors";
import { QUEUE_CONFIG_FAST, QUEUE_CONFIG_REAL, withoutMerging, type QueueConfig } from "./config";
import { plusMinusFor, queueTimes, rangeFor, tick, widenStepFor } from "./pairing";
import type { ColorPref, PairingEntry, TickDeps, TickEffect } from "./types";

const T = 1_763_456_000_000;
const C = QUEUE_CONFIG_REAL;
const none: TickDeps = { recentlyPlayed: () => null, isBlocked: () => false };

function entry(userRef: string, rating: number, over: Partial<PairingEntry> = {}): PairingEntry {
  return {
    userRef,
    rating,
    preset: "5+3",
    color: "random",
    joinedAt: T,
    widenedSent: false,
    connected: true,
    pairing: false,
    ...over,
  };
}
const pairs = (fx: TickEffect[]) =>
  fx.filter((f): f is Extract<TickEffect, { kind: "pair" }> => f.kind === "pair").map((p) => [p.a.userRef, p.b.userRef].sort().join("+"));
const kinds = (fx: TickEffect[], k: TickEffect["kind"]) => fx.filter((f) => f.kind === k);

describe("pairing tick", () => {
  it("±100 before 20 s, ±200 after", () => {
    const a = entry("a", 1200);
    assert.deepEqual(pairs(tick([a, entry("b", 1300)], T + 1_000, C, none)), ["a+b"]);
    assert.deepEqual(pairs(tick([a, entry("b", 1301)], T + 1_000, C, none)), []);
    assert.deepEqual(pairs(tick([a, entry("b", 1350)], T + 19_999, C, none)), []);
    assert.deepEqual(pairs(tick([a, entry("b", 1400)], T + 20_000, C, none)), ["a+b"]);
    assert.deepEqual(pairs(tick([a, entry("b", 1401)], T + 29_999, C, none)), []);
  });

  it("fix-r25: every step of the schedule: +100 at 20 s and every 10 s after, any rating from 60 s", () => {
    const steps: [number, number, number][] = [
      [0, 100, 0],
      [19_999, 100, 0],
      [20_000, 200, 1],
      [29_999, 200, 1],
      [30_000, 300, 2],
      [39_999, 300, 2],
      [40_000, 400, 3],
      [49_999, 400, 3],
      [50_000, 500, 4],
      [59_999, 500, 4],
      [60_000, Infinity, 5],
      [119_999, Infinity, 5],
    ];
    for (const [waited, plusMinus, step] of steps) {
      assert.equal(plusMinusFor(waited, C), plusMinus, `± after ${waited} ms`);
      assert.equal(widenStepFor(waited, C), step, `step after ${waited} ms`);
      if (waited >= C.TIMEOUT_MS || plusMinus === Infinity) continue;
      // Two members who joined together pair at exactly that gap and not one point beyond it.
      const a = entry("a", 1200);
      assert.deepEqual(pairs(tick([a, entry("b", 1200 + plusMinus)], T + waited, C, none)), ["a+b"], `gap ${plusMinus} after ${waited} ms`);
      assert.deepEqual(pairs(tick([a, entry("b", 1201 + plusMinus)], T + waited, C, none)), [], `gap ${plusMinus + 1} after ${waited} ms`);
    }
    // The fast profile runs the same schedule at a tenth of the time.
    assert.deepEqual(
      [0, 1_999, 2_000, 3_000, 4_000, 5_000, 5_999, 6_000, 11_999].map((w) => plusMinusFor(w, QUEUE_CONFIG_FAST)),
      [100, 100, 200, 300, 400, 500, 500, Infinity, Infinity],
    );
  });

  it("fix-r25: any rating from 60 s (a gap of 2,000 pairs), and not a moment before", () => {
    const a = entry("a", 600);
    const b = entry("b", 2600);
    assert.deepEqual(pairs(tick([a, b], T + 59_999, C, none)), []);
    assert.deepEqual(pairs(tick([a, b], T + 60_000, C, none)), ["a+b"]);
    assert.deepEqual(pairs(tick([a, b], T + 119_999, C, none)), ["a+b"]);
  });

  it("fix-r25 either range: the longer waiter's range decides, so a newcomer pairs at once", () => {
    // One side widened and the other not: a gap of 150 pairs as soon as the older entry accepts it.
    const old = entry("a", 1200, { joinedAt: T });
    const fresh = entry("b", 1350, { joinedAt: T + 15_000 });
    assert.deepEqual(pairs(tick([old, fresh], T + 19_999, C, none)), []);
    assert.deepEqual(pairs(tick([old, fresh], T + 20_000, C, none)), ["a+b"]);
    // A 0 s newcomer 600 points away pairs with a 70 s waiter on the join's own tick.
    const waiter = entry("w", 1200, { joinedAt: T });
    const newcomer = entry("n", 1800, { joinedAt: T + 70_000 });
    assert.deepEqual(pairs(tick([waiter, newcomer], T + 70_000, C, none)), ["n+w"]);
    // …and with a 50 s waiter (±500) only when the gap is within 500.
    assert.deepEqual(pairs(tick([waiter, entry("n", 1800, { joinedAt: T + 50_000 })], T + 50_000, C, none)), []);
    assert.deepEqual(pairs(tick([waiter, entry("n", 1700, { joinedAt: T + 50_000 })], T + 50_000, C, none)), ["n+w"]);
  });

  it("fix-r25: two simultaneous joiners 600 apart pair only once the range reaches them (any rating, 60 s)", () => {
    const a = entry("a", 1200);
    const b = entry("b", 1800);
    for (const waited of [0, 20_000, 30_000, 40_000, 50_000, 59_999]) {
      assert.deepEqual(pairs(tick([a, b], T + waited, C, none)), [], `no pair after ${waited} ms`);
    }
    assert.deepEqual(pairs(tick([a, b], T + 60_000, C, none)), ["a+b"]);
    // 450 apart: reached by the ±500 step at 50 s.
    const c = entry("c", 1650);
    assert.deepEqual(pairs(tick([a, c], T + 49_999, C, none)), []);
    assert.deepEqual(pairs(tick([a, c], T + 50_000, C, none)), ["a+c"]);
  });

  it("fix-r25: the closest rating still wins when the range is unlimited", () => {
    const a = entry("a", 1200);
    const far = entry("b", 2400, { joinedAt: T + 1 });
    const near = entry("c", 1500, { joinedAt: T + 2 });
    const nearest = entry("d", 1190, { joinedAt: T + 90_000 });
    assert.deepEqual(pairs(tick([a, far, near], T + 90_000, C, none)), ["a+c"]);
    // A newcomer who is closer than both waiters is taken first; the two left over pair with each other.
    assert.deepEqual(pairs(tick([a, far, near, nearest], T + 90_000, C, none)), ["a+d", "b+c"]);
    // The same preset still comes before a closer merged one.
    const merged = entry("e", 1201, { preset: "3+2", joinedAt: T + 3 });
    assert.deepEqual(pairs(tick([a, merged, far], T + 90_000, C, none)), ["a+b"]);
  });

  it("different presets never pair before both waited 20 s, do after, and the older entry's preset wins", () => {
    const a = entry("a", 1200, { preset: "5+3", joinedAt: T });
    const b = entry("b", 1210, { preset: "3+2", joinedAt: T + 5_000 });
    assert.deepEqual(pairs(tick([a, b], T + 21_000, C, none)), [], "b has waited only 16 s");
    const fx = tick([b, a], T + 25_000, C, none);
    const p = kinds(fx, "pair")[0] as Extract<TickEffect, { kind: "pair" }>;
    assert.equal(p.a.userRef, "a");
    assert.equal(p.preset, "5+3");
    assert.equal(p.merged, true);
  });

  it("same-preset candidates win over closer cross-preset ones", () => {
    const a = entry("a", 1200, { preset: "5+3" });
    const close = entry("b", 1201, { preset: "3+2", joinedAt: T + 1 });
    const same = entry("c", 1290, { preset: "5+3", joinedAt: T + 2 });
    const fx = tick([a, close, same], T + 30_000, C, none);
    assert.deepEqual(pairs(fx), ["a+c"]);
    assert.equal((kinds(fx, "pair")[0] as Extract<TickEffect, { kind: "pair" }>).merged, false);
  });

  it("the closest rating, then the longest wait", () => {
    const a = entry("a", 1200);
    const far = entry("b", 1280, { joinedAt: T + 1 });
    const near = entry("c", 1230, { joinedAt: T + 2 });
    assert.deepEqual(pairs(tick([a, far, near], T + 3_000, C, none)), ["a+c"]);
    const tieOld = entry("d", 1230, { joinedAt: T + 1 });
    assert.deepEqual(pairs(tick([a, near, tieOld], T + 3_000, C, none)), ["a+d"]);
  });

  it("different groups and legend vs standard never share a bucket", () => {
    const key = (preset: TcPreset, legend: boolean) =>
      bucketKey({ preset, start: legend ? "legend" : "start", slug: legend ? "opera-game" : null });
    assert.notEqual(key("2+1", false), key("3+0", false));
    assert.notEqual(key("5+3", false), key("5+3", true));
    assert.notEqual(key("10+0", true), key("5+0", true));
    // Group entries by key and tick per bucket, as the Matchmaker does: a Bullet and a Blitz player never meet.
    const bullet = entry("a", 1200, { preset: "2+1" });
    const blitz = entry("b", 1200, { preset: "3+0" });
    const buckets = new Map<string, PairingEntry[]>();
    for (const e of [bullet, blitz]) {
      const k = bucketKey({ preset: e.preset, start: "start" });
      buckets.set(k, [...(buckets.get(k) ?? []), e]);
    }
    for (const b of buckets.values()) assert.deepEqual(pairs(tick(b, T + 50_000, C, none)), []);
  });

  it("MERGE_PRESETS_AT_MS = null switches merging off", () => {
    const off = withoutMerging(C);
    const a = entry("a", 1200, { preset: "5+3" });
    const b = entry("b", 1200, { preset: "3+2" });
    assert.deepEqual(pairs(tick([a, b], T + 59_000, off, none)), []);
    const w = kinds(tick([a], T + 20_000, off, none), "widened")[0] as Extract<TickEffect, { kind: "widened" }>;
    assert.equal(w.merged, false);
  });

  it("w+w and b+b never pair; w+random pairs and the w player is White", () => {
    assert.deepEqual(pairs(tick([entry("a", 1200, { color: "w" }), entry("b", 1200, { color: "w" })], T + 1, C, none)), []);
    assert.deepEqual(pairs(tick([entry("a", 1200, { color: "b" }), entry("b", 1200, { color: "b" })], T + 1, C, none)), []);
    const fx = tick([entry("a", 1200, { color: "random" }), entry("b", 1200, { color: "w", joinedAt: T + 1 })], T + 2, C, none);
    const p = kinds(fx, "pair")[0] as Extract<TickEffect, { kind: "pair" }>;
    assert.equal(assignColors(p.a, p.b, { balance: () => 0 }, "cgame1").white.userRef, "b");
  });

  it("oldest first: with three entries in range the oldest pairs first", () => {
    const a = entry("a", 1200, { joinedAt: T });
    const b = entry("b", 1250, { joinedAt: T + 1_000 });
    const c = entry("c", 1201, { joinedAt: T + 2_000 });
    // b is closer to c than a is to b, but a (oldest) chooses first and takes c (gap 1).
    assert.deepEqual(pairs(tick([c, b, a], T + 3_000, C, none)), ["a+c"]);
  });

  it("disconnected and pairing entries are skipped", () => {
    const a = entry("a", 1200);
    assert.deepEqual(pairs(tick([a, entry("b", 1200, { connected: false })], T + 1, C, none)), []);
    assert.deepEqual(pairs(tick([a, entry("b", 1200, { pairing: true })], T + 1, C, none)), []);
    assert.deepEqual(pairs(tick([a, entry("b", 1200, { pairing: true }), entry("c", 1290)], T + 1, C, none)), ["a+c"]);
  });

  it("the previous opponent is skipped for the first 20 s only, and blocks always", () => {
    const a = entry("a", 1200);
    const b = entry("b", 1200);
    const recent: TickDeps = { recentlyPlayed: () => 10_000, isBlocked: () => false };
    assert.deepEqual(pairs(tick([a, b], T + 5_000, C, recent)), []);
    assert.deepEqual(pairs(tick([a, b], T + 20_000, C, recent)), ["a+b"]);
    const longAgo: TickDeps = { recentlyPlayed: () => 60_000, isBlocked: () => false };
    assert.deepEqual(pairs(tick([a, b], T + 5_000, C, longAgo)), ["a+b"]);
    const blocked: TickDeps = { recentlyPlayed: () => null, isBlocked: () => true };
    assert.deepEqual(pairs(tick([a, b], T + 40_000, C, blocked)), []);
  });

  it("fix-r5 F14: an entry whose only compatible opponent is held back as a recent one is told so once, with when it ends", () => {
    const a = entry("a", 1200);
    const b = entry("b", 1200, { joinedAt: T + 2_000 });
    const recent: TickDeps = { recentlyPlayed: () => 10_000, isBlocked: () => false };
    const fx = tick([a, b], T + 5_000, C, recent);
    const held = kinds(fx, "held") as Extract<TickEffect, { kind: "held" }>[];
    assert.deepEqual(held.map((h) => [h.e.userRef, h.until]), [["a", T + 22_000], ["b", T + 22_000]], "free once both waited 20 s");
    assert.equal(kinds(tick([{ ...a, heldSent: true }, { ...b, heldSent: true }], T + 6_000, C, recent), "held").length, 0, "once");
    // Someone new and compatible: paired with them, nothing held.
    const c = entry("c", 1210, { joinedAt: T + 1_000 });
    const withC: TickDeps = { recentlyPlayed: (x, y) => ([x.userRef, y.userRef].sort().join() === "a,b" ? 10_000 : null), isBlocked: () => false };
    const fx2 = tick([a, b, c], T + 5_000, C, withC);
    assert.deepEqual(pairs(fx2), ["a+c"]);
    assert.equal(kinds(fx2, "held").length, 0, "a and c pair; b's old opponent is gone, nothing to tell");
    // The recent window ends first (55 s ago): free when it does.
    const late: TickDeps = { recentlyPlayed: () => 55_000, isBlocked: () => false };
    assert.deepEqual((kinds(tick([a, b], T + 5_000, C, late), "held") as Extract<TickEffect, { kind: "held" }>[]).map((h) => h.until), [T + 10_000, T + 10_000]);
    // A blocked pair is never "held" (a block is never revealed).
    assert.equal(kinds(tick([a, b], T + 5_000, C, { recentlyPlayed: () => 10_000, isBlocked: () => true }), "held").length, 0);
  });

  it("times out at exactly 120 000 ms (fix-r25; was 60 000) and never pairs a timed-out entry", () => {
    const a = entry("a", 1200);
    assert.equal(kinds(tick([a], T + 60_000, C, none), "timeout").length, 0);
    assert.equal(kinds(tick([a], T + 119_999, C, none), "timeout").length, 0);
    const fx = tick([a, entry("b", 1200, { joinedAt: T + 119_000 })], T + 120_000, C, none);
    assert.deepEqual(
      kinds(fx, "timeout").map((f) => (f as Extract<TickEffect, { kind: "timeout" }>).searchedMs),
      [120_000],
    );
    assert.deepEqual(pairs(fx), []);
  });

  it("sends the widened notice once, with `merged`", () => {
    const a = entry("a", 1200);
    assert.equal(kinds(tick([a], T + 19_999, C, none), "widened").length, 0);
    const w = kinds(tick([a], T + 20_000, C, none), "widened") as Extract<TickEffect, { kind: "widened" }>[];
    assert.deepEqual(w.map((x) => [x.e.userRef, x.range, x.merged]), [["a", 200, true]]);
    assert.equal(kinds(tick([{ ...a, widenedSent: true }], T + 25_000, C, none), "widened").length, 0);
  });

  it("fix-r25: one widened notice per step, with the new ± value; `any` once unlimited", () => {
    const a = entry("a", 1200);
    const at = (waited: number, sent: Partial<PairingEntry>) =>
      (kinds(tick([{ ...a, ...sent }], T + waited, C, none), "widened") as Extract<TickEffect, { kind: "widened" }>[]).map((x) => [x.range, x.step, x.any]);
    assert.deepEqual(at(20_000, {}), [[200, 1, false]]);
    assert.deepEqual(at(29_999, { widenedSent: true, widenStep: 1 }), [], "nothing between steps");
    assert.deepEqual(at(30_000, { widenedSent: true, widenStep: 1 }), [[300, 2, false]]);
    assert.deepEqual(at(40_000, { widenedSent: true, widenStep: 2 }), [[400, 3, false]]);
    assert.deepEqual(at(50_000, { widenedSent: true, widenStep: 3 }), [[500, 4, false]]);
    assert.deepEqual(at(60_000, { widenedSent: true, widenStep: 4 }), [[500, 5, true]], "any rating: the ± value stays the last limited one");
    assert.deepEqual(at(119_999, { widenedSent: true, widenStep: 5 }), []);
    // A search resumed late (a reconnect to another process) hears its current step once, not every step it missed.
    assert.deepEqual(at(45_000, {}), [[400, 3, false]]);
    // An entry marked by an older process (no `widenStep`) counts as told about the first step only.
    assert.deepEqual(at(25_000, { widenedSent: true }), []);
    assert.deepEqual(at(35_000, { widenedSent: true }), [[300, 2, false]]);
  });

  it("the fast profile widens at 2 s, steps every second and times out at 12 s", () => {
    const a = entry("a", 1200);
    assert.equal(kinds(tick([a], T + 2_000, QUEUE_CONFIG_FAST, none), "widened").length, 1);
    assert.equal(kinds(tick([{ ...a, widenedSent: true, widenStep: 1 }], T + 3_000, QUEUE_CONFIG_FAST, none), "widened").length, 1);
    assert.equal(kinds(tick([a], T + 11_999, QUEUE_CONFIG_FAST, none), "timeout").length, 0);
    assert.equal(kinds(tick([a], T + 12_000, QUEUE_CONFIG_FAST, none), "timeout").length, 1);
  });

  it("never mutates the bucket", () => {
    const bucket = [entry("a", 1200), entry("b", 1210, { joinedAt: T + 1 })];
    const copy = JSON.parse(JSON.stringify(bucket));
    tick(bucket, T + 30_000, C, none);
    assert.deepEqual(bucket, copy);
  });

  it("the join ack's range and times", () => {
    assert.deepEqual(rangeFor(1184, 0, C), { min: 1084, max: 1284, plusMinus: 100 });
    assert.deepEqual(rangeFor(1184.4, 20_000, C), { min: 984, max: 1384, plusMinus: 200 });
    assert.deepEqual(rangeFor(1184, 30_000, C), { min: 884, max: 1484, plusMinus: 300 });
    assert.deepEqual(rangeFor(1184, 59_999, C), { min: 684, max: 1684, plusMinus: 500 });
    // Unlimited: `any`, over the last limited window (a reader that does not know `any` still shows a valid range).
    assert.deepEqual(rangeFor(1184, 60_000, C), { min: 684, max: 1684, plusMinus: 500, any: true });
    // The window never leaves the wire's 0–4000 rating bounds.
    assert.deepEqual(rangeFor(250, 50_000, C), { min: 0, max: 750, plusMinus: 500 });
    assert.deepEqual(rangeFor(3_900, 30_000, C), { min: 3_600, max: 4_000, plusMinus: 300 });
    assert.deepEqual(queueTimes(T, C), { widenAt: T + 20_000, mergeAt: T + 20_000, timeoutAt: T + 120_000 });
    assert.equal(queueTimes(T, withoutMerging(C)).mergeAt, null);
  });
});

describe("pairing property test (1,000 random buckets)", () => {
  it("nobody pairs twice; every pair is within the wider of the two ranges, the merge rule, the colour rule and the recent rule", () => {
    const rnd = mulberry32(20261118);
    const colors: ColorPref[] = ["w", "b", "random"];
    let totalPairs = 0;
    let merged = 0;
    for (let n = 0; n < 1_000; n++) {
      const cfg: QueueConfig = rnd() < 0.2 ? withoutMerging(C) : C;
      const group = (["bullet", "blitz", "rapid"] as const)[Math.floor(rnd() * 3)]!;
      const presets = TC_PRESET_KEYS.filter((p) => groupOf(p) === group);
      const now = T + 200_000;
      const size = 1 + Math.floor(rnd() * 14);
      const bucket: PairingEntry[] = [];
      for (let i = 0; i < size; i++) {
        bucket.push(
          entry(`u${n}_${i}`, Math.round(800 + rnd() * 900), {
            preset: presets[Math.floor(rnd() * presets.length)]!,
            color: colors[Math.floor(rnd() * 3)]!,
            joinedAt: now - Math.floor(rnd() * 130_000),
            widenedSent: rnd() < 0.3,
            connected: rnd() < 0.9,
            pairing: rnd() < 0.05,
          }),
        );
      }
      const recentPairs = new Set<string>();
      for (let i = 0; i + 1 < size; i++) if (rnd() < 0.2) recentPairs.add([bucket[i]!.userRef, bucket[i + 1]!.userRef].sort().join("+"));
      const deps: TickDeps = {
        recentlyPlayed: (a, b) => (recentPairs.has([a.userRef, b.userRef].sort().join("+")) ? 5_000 : null),
        isBlocked: () => false,
      };
      const fx = tick(bucket, now, cfg, deps);
      const waited = (e: PairingEntry) => now - e.joinedAt;
      const range = (e: PairingEntry) => plusMinusFor(waited(e), cfg);
      const used = new Set<string>();
      for (const f of fx) {
        if (f.kind === "timeout") assert.ok(waited(f.e) >= cfg.TIMEOUT_MS);
        if (f.kind === "widened") {
          assert.ok(waited(f.e) >= cfg.WIDEN_AT_MS && waited(f.e) < cfg.TIMEOUT_MS);
          assert.equal(f.step, widenStepFor(waited(f.e), cfg));
          assert.ok(f.step > (f.e.widenedSent ? 1 : 0), `bucket ${n}: step ${f.step} told twice`);
        }
        if (f.kind !== "pair") continue;
        totalPairs++;
        const { a, b } = f;
        for (const e of [a, b]) {
          assert.ok(!used.has(e.userRef), `bucket ${n}: ${e.userRef} paired twice`);
          used.add(e.userRef);
          assert.ok(e.connected && !e.pairing && waited(e) < cfg.TIMEOUT_MS, `bucket ${n}: ${e.userRef} not live`);
        }
        const gap = Math.abs(a.rating - b.rating);
        assert.ok(gap <= Math.max(range(a), range(b)), `bucket ${n}: gap ${gap} outside both ranges`);
        assert.ok(colorsCompatible(a.color, b.color), `bucket ${n}: ${a.color}+${b.color}`);
        assert.ok(a.joinedAt <= b.joinedAt, `bucket ${n}: a is the older entry`);
        assert.equal(f.preset, a.preset);
        assert.equal(f.merged, a.preset !== b.preset);
        if (f.merged) {
          merged++;
          assert.ok(cfg.MERGE_PRESETS_AT_MS !== null, `bucket ${n}: merged with merging off`);
          assert.ok(waited(a) >= cfg.MERGE_PRESETS_AT_MS! && waited(b) >= cfg.MERGE_PRESETS_AT_MS!, `bucket ${n}: early merge`);
        }
        if (recentPairs.has([a.userRef, b.userRef].sort().join("+"))) {
          assert.ok(waited(a) >= cfg.WIDEN_AT_MS && waited(b) >= cfg.WIDEN_AT_MS, `bucket ${n}: recent opponent too early`);
        }
      }
    }
    assert.ok(totalPairs > 1_000, `only ${totalPairs} pairs: the generator is too strict to test anything`);
    assert.ok(merged > 20, `only ${merged} merged pairs`);
  });
});
