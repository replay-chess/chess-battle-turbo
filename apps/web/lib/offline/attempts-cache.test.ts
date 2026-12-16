// lib/offline/attempts-sync.ts applyAttemptsToCache (fix-r5 F9; staging 2026-12-16: the Weakness Profile showed the
// previous puzzle rating for ~2 s after a graded puzzle, the Mistake Bank opened ~2 s after a grade the old counts).
// Once a batch's answer is in, no stale number is painted: what the answer knows is written, the rest is dropped.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { qk } from "@/lib/api/keys";
import { applyAttemptsToCache } from "./attempts-sync";

const bankData = (due: number, dueRaw: number) => ({
  pages: [{ data: { state: "default", counts: { due, dueRaw, all: 500, capRemaining: 8, cap: 10 }, rows: [] }, meta: { nextCursor: null, complete: false } }],
  pageParams: [null],
});
const result = { bankDue: 7, capRemaining: 7, rating: { value: 1694.6, rd: 80, vol: 0.06, provisional: false } };

describe("applyAttemptsToCache", () => {
  it("a mounted Weakness Profile reads the new puzzle rating from the answer (no refetch wait)", () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.train.weakness(), { rating: 1688, top: [] });
    const watch = new QueryObserver(qc, { queryKey: qk.train.weakness(), enabled: false });
    const off = watch.subscribe(() => undefined);
    applyAttemptsToCache(qc, result);
    assert.equal((qc.getQueryData(qk.train.weakness()) as { rating: number }).rating, 1695);
    off();
  });

  it("a mounted bank list gets the exact due and cap from the answer; one nobody shows is dropped (the next visit seeds fresh)", () => {
    const qc = new QueryClient();
    const shown = qk.train.bank({});
    const hidden = qk.train.bank({ view: "all" });
    qc.setQueryData(shown, bankData(8, 420));
    qc.setQueryData(hidden, bankData(8, 420));
    qc.setQueryData(qk.train.weakness(), { rating: 1688, top: [] });
    const watch = new QueryObserver(qc, { queryKey: shown, enabled: false });
    const off = watch.subscribe(() => undefined);
    applyAttemptsToCache(qc, result);
    const counts = (qc.getQueryData(shown) as ReturnType<typeof bankData>).pages[0]!.data.counts;
    assert.deepEqual({ due: counts.due, cap: counts.capRemaining }, { due: 7, cap: 7 });
    assert.equal(qc.getQueryData(hidden), undefined, "the old copy is never painted again");
    assert.equal(qc.getQueryData(qk.train.weakness()), undefined, "an unmounted profile is dropped too");
    off();
  });

  it("a batch without a puzzle leaves the rating alone", () => {
    const qc = new QueryClient();
    qc.setQueryData(qk.train.weakness(), { rating: 1688, top: [] });
    const off = new QueryObserver(qc, { queryKey: qk.train.weakness(), enabled: false }).subscribe(() => undefined);
    applyAttemptsToCache(qc, { bankDue: 7, capRemaining: 7 });
    assert.equal((qc.getQueryData(qk.train.weakness()) as { rating: number }).rating, 1688);
    off();
  });
});
