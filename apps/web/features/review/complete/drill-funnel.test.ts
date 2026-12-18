// fix-r8 (reg-5920 review-to-bank.spec:74 "drill_from_review_clicked count 0"): a click before Review complete hydrated
// followed the plain link without its onClick; the runner then reports the step itself, never twice.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { reportUnhydratedDrillClick, trackDrillClicked } from "./drill-funnel";

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

describe("the drill funnel's click step", () => {
  it("a hydrated click sends the event once; the runner adds nothing", () => {
    const sent: number[] = [];
    const store = memoryStorage();
    const deps = { track: (n: number) => sent.push(n), storage: () => store };
    trackDrillClicked(3, deps);
    reportUnhydratedDrillClick(3, deps);
    assert.deepEqual(sent, [3]);
  });
  it("a click before hydration (no onClick): the runner sends it once", () => {
    const sent: number[] = [];
    const store = memoryStorage();
    const deps = { track: (n: number) => sent.push(n), storage: () => store };
    reportUnhydratedDrillClick(3, deps);
    assert.deepEqual(sent, [3]);
  });
  it("no storage: the runner never guesses (no double count)", () => {
    const sent: number[] = [];
    const broken = () => {
      throw new Error("blocked");
    };
    reportUnhydratedDrillClick(3, { track: (n) => sent.push(n), storage: broken });
    assert.deepEqual(sent, []);
  });
});
