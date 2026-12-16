// The pairing tick (phase-09 plan 8.2.4, 12.1), including the property test over 1,000 random buckets.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mulberry32 } from "../bot/strength";
import { TC_PRESET_KEYS, type TcPreset } from "../rules/timeClass";
import { bucketKey, groupOf } from "./bucket-key";
import { assignColors, colorsCompatible } from "./colors";
import { QUEUE_CONFIG_FAST, QUEUE_CONFIG_REAL, withoutMerging, type QueueConfig } from "./config";
import { queueTimes, rangeFor, tick } from "./pairing";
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
    assert.deepEqual(pairs(tick([a, entry("b", 1401)], T + 30_000, C, none)), []);
  });

  it("mutual acceptance: one side widened and the other not → no pair at a gap of 150", () => {
    const old = entry("a", 1200, { joinedAt: T });
    const fresh = entry("b", 1350, { joinedAt: T + 15_000 });
    assert.deepEqual(pairs(tick([old, fresh], T + 25_000, C, none)), []);
    assert.deepEqual(pairs(tick([old, fresh], T + 35_000, C, none)), ["a+b"]);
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

  it("times out at exactly 60 000 ms and never pairs a timed-out entry", () => {
    const a = entry("a", 1200);
    assert.equal(kinds(tick([a], T + 59_999, C, none), "timeout").length, 0);
    const fx = tick([a, entry("b", 1200, { joinedAt: T + 59_000 })], T + 60_000, C, none);
    assert.deepEqual(
      kinds(fx, "timeout").map((f) => (f as Extract<TickEffect, { kind: "timeout" }>).searchedMs),
      [60_000],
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

  it("the fast profile widens at 2 s and times out at 6 s", () => {
    const a = entry("a", 1200);
    assert.equal(kinds(tick([a], T + 2_000, QUEUE_CONFIG_FAST, none), "widened").length, 1);
    assert.equal(kinds(tick([a], T + 6_000, QUEUE_CONFIG_FAST, none), "timeout").length, 1);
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
    assert.deepEqual(queueTimes(T, C), { widenAt: T + 20_000, mergeAt: T + 20_000, timeoutAt: T + 60_000 });
    assert.equal(queueTimes(T, withoutMerging(C)).mergeAt, null);
  });
});

describe("pairing property test (1,000 random buckets)", () => {
  it("nobody pairs twice; every pair is within both ranges, the merge rule, the colour rule and the recent rule", () => {
    const rnd = mulberry32(20261118);
    const colors: ColorPref[] = ["w", "b", "random"];
    let totalPairs = 0;
    let merged = 0;
    for (let n = 0; n < 1_000; n++) {
      const cfg: QueueConfig = rnd() < 0.2 ? withoutMerging(C) : C;
      const group = (["bullet", "blitz", "rapid"] as const)[Math.floor(rnd() * 3)]!;
      const presets = TC_PRESET_KEYS.filter((p) => groupOf(p) === group);
      const now = T + 100_000;
      const size = 1 + Math.floor(rnd() * 14);
      const bucket: PairingEntry[] = [];
      for (let i = 0; i < size; i++) {
        bucket.push(
          entry(`u${n}_${i}`, Math.round(800 + rnd() * 900), {
            preset: presets[Math.floor(rnd() * presets.length)]!,
            color: colors[Math.floor(rnd() * 3)]!,
            joinedAt: now - Math.floor(rnd() * 70_000),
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
      const range = (e: PairingEntry) => (waited(e) < cfg.WIDEN_AT_MS ? cfg.RANGE_TIGHT : cfg.RANGE_WIDE);
      const used = new Set<string>();
      for (const f of fx) {
        if (f.kind === "timeout") assert.ok(waited(f.e) >= cfg.TIMEOUT_MS);
        if (f.kind === "widened") assert.ok(!f.e.widenedSent && waited(f.e) >= cfg.WIDEN_AT_MS && waited(f.e) < cfg.TIMEOUT_MS);
        if (f.kind !== "pair") continue;
        totalPairs++;
        const { a, b } = f;
        for (const e of [a, b]) {
          assert.ok(!used.has(e.userRef), `bucket ${n}: ${e.userRef} paired twice`);
          used.add(e.userRef);
          assert.ok(e.connected && !e.pairing && waited(e) < cfg.TIMEOUT_MS, `bucket ${n}: ${e.userRef} not live`);
        }
        const gap = Math.abs(a.rating - b.rating);
        assert.ok(gap <= range(a) && gap <= range(b), `bucket ${n}: gap ${gap} outside a range`);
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
