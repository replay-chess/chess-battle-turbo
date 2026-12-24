import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { HERE } from "../src/env";
import { ADDED_FAIL, RAW_FAIL, RAW_LOOK } from "../src/rules";
import { DEVICES, FEATURE, SHOTS, shotsOf } from "../src/spec";
import { plan } from "../src/template";

const all = [...DEVICES.ios, ...DEVICES.android];

test("the sizes are the ones the stores ask for", () => {
  const size = (id: string) => { const d = all.find((x) => x.id === id)!; return [d.width, d.height]; };
  assert.deepEqual(size("iphone-large"), [1320, 2868]);
  assert.deepEqual(size("iphone-medium"), [1206, 2622]);
  assert.deepEqual(size("ipad-13"), [2064, 2752]);
  assert.deepEqual(size("phone"), [1080, 1920]);
  assert.deepEqual([FEATURE.width, FEATURE.height], [1024, 500]);
  for (const d of DEVICES.android) {
    const [short, long] = [Math.min(d.width, d.height), Math.max(d.width, d.height)];
    assert.ok(short >= 1080 && long <= 3840 && long <= short * 2, d.id);
  }
});

test("Google gets no device frame, tablets get no added text", () => {
  for (const d of DEVICES.android) assert.equal(d.frame, "none");
  for (const d of DEVICES.android.filter((x) => x.id.startsWith("tablet"))) assert.equal(d.layout, "raw");
});

test("captions, small lines and alt texts keep the rules", () => {
  const letters = (s: string) => s.replace(/\s/g, "");
  for (const s of SHOTS) {
    assert.equal(letters(s.tall.join("")), letters(s.caption));
    assert.equal(letters(s.wide.join("")), letters(s.caption));
    assert.ok(s.alt.length <= 140, `alt ${s.n}`);
    for (const t of [s.caption, s.note ?? "", s.alt, FEATURE.alt]) for (const r of ADDED_FAIL) assert.ok(!r.test.test(t), `${t}: ${r.why}`);
  }
  assert.ok(FEATURE.alt.length <= 140);
});

test("grounds alternate, so neighbours never melt together", () => {
  for (const [i, s] of SHOTS.entries()) if (i) assert.notEqual(s.ground, SHOTS[i - 1]!.ground);
});

test("a screen is never enlarged", () => {
  for (const d of all.filter((x) => x.layout === "store")) for (const s of shotsOf(d)) assert.ok(plan(d, s, { x: 0.1, y: 0.1, w: 0.8, h: 0.8, px: 1024 }).frame.screenW <= d.width, `${d.id} ${s.id}`);
});

test("the words that must not be in a picture are found, chess is left alone", () => {
  const hit = (t: string, rules = RAW_FAIL) => rules.some((r) => r.test.test(t));
  for (const t of ["This screen is not built yet.", "TestPool", "e2e_user_a", "http://localhost:3000", "undefined", "vs Chess.com", "Lichess import", "$4.99", "€ 5", "Coming soon", "Optional(12)", "/train/bank", "Something went wrong"]) assert.ok(hit(t), t);
  for (const t of ["19.Rxf5 was better", "Good evening, knightowl_88.", "Start today's plan ¿$12 min", "Italian Game", "9:41", "Accuracy 77 · opp 85", "tal_fan_77 1220"]) assert.ok(!hit(t), t);
  assert.ok(hit("Missed free pieces", RAW_LOOK));
});

test("the fonts of the design system are there", () => {
  assert.ok(existsSync(path.resolve(HERE, "../../../packages/native-design/fonts")));
});
