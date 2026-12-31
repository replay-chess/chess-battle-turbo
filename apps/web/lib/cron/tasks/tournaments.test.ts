// The tournaments backstop's control flow (phase-12 plan §7.8 "Daily backstop", §10.2): overdue arenas are finalized
// before stale lobbies are cancelled, only the writes that happened are counted, one warning per kind when it acted,
// none when it did nothing, and no new work after the cron deadline. The database paths (the conditional writes, a
// legacy row left alone) run on Postgres in test/api/internal-tournaments.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runTournamentBackstop, tournamentsBackstopTask, type TournamentBackstopDeps } from "./tournaments";

function deps(over: Partial<TournamentBackstopDeps> = {}) {
  const calls: string[] = [];
  const warnings: [string, string[]][] = [];
  const failures: [string, string, string][] = [];
  const d: TournamentBackstopDeps = {
    overdue: async () => ["late-a", "late-b"],
    stale: async () => ["stale-a"],
    finalize: async (slug) => {
      calls.push(`finalize:${slug}`);
      return slug !== "late-b";
    },
    cancel: async (slug) => {
      calls.push(`cancel:${slug}`);
      return true;
    },
    warn: (message, slugs) => warnings.push([message, slugs]),
    fail: (step, slug, err) => failures.push([step, slug, err instanceof Error ? err.message : String(err)]),
    ...over,
  };
  return { d, calls, warnings, failures };
}

const NOW = Date.parse("2026-12-03T09:00:00Z");

describe("tournaments backstop", () => {
  it("finalizes, then cancels; counts only what changed; one warning per kind", async () => {
    const { d, calls, warnings } = deps();
    const out = await runTournamentBackstop({ now: new Date(NOW), clock: () => NOW, deadlineMs: NOW + 50_000 }, d);
    assert.deepEqual(calls, ["finalize:late-a", "finalize:late-b", "cancel:stale-a"]);
    assert.deepEqual(out, { count: 2, detail: { finalized: 1, cancelled: 1, failed: 0 } }, "late-b was finalized elsewhere meanwhile");
    assert.deepEqual(warnings, [
      ["tournament.backstop_finalized", ["late-a"]],
      ["tournament.backstop_cancelled", ["stale-a"]],
    ]);
  });

  it("quiet when nothing is overdue", async () => {
    const { d, warnings } = deps({ overdue: async () => [], stale: async () => [] });
    const out = await runTournamentBackstop({ now: new Date(NOW), clock: () => NOW, deadlineMs: NOW + 50_000 }, d);
    assert.deepEqual(out, { count: 0, detail: { finalized: 0, cancelled: 0, failed: 0 } });
    assert.deepEqual(warnings, []);
  });

  it("one throwing finalize or cancel is reported with its slug and skipped; every later slug still runs (verify-1 C1)", async () => {
    const { d, calls, warnings, failures } = deps({
      overdue: async () => ["stuck-arena", "other-overdue"],
      stale: async () => ["bad-lobby", "stale-lobby"],
      finalize: async (slug) => {
        calls.push(`finalize:${slug}`);
        if (slug === "stuck-arena") throw new Error("FinalStandingsV1 is 78282 B (> 65536)");
        return true;
      },
      cancel: async (slug) => {
        calls.push(`cancel:${slug}`);
        if (slug === "bad-lobby") throw new Error("canceling statement due to statement timeout");
        return true;
      },
    });
    const out = await runTournamentBackstop({ now: new Date(NOW), clock: () => NOW, deadlineMs: NOW + 50_000 }, d);
    assert.deepEqual(calls, ["finalize:stuck-arena", "finalize:other-overdue", "cancel:bad-lobby", "cancel:stale-lobby"]);
    assert.deepEqual(out, { count: 2, detail: { finalized: 1, cancelled: 1, failed: 2 } });
    assert.deepEqual(failures, [
      ["finalize", "stuck-arena", "FinalStandingsV1 is 78282 B (> 65536)"],
      ["cancel", "bad-lobby", "canceling statement due to statement timeout"],
    ]);
    assert.deepEqual(warnings, [
      ["tournament.backstop_finalized", ["other-overdue"]],
      ["tournament.backstop_cancelled", ["stale-lobby"]],
    ]);
  });

  it("takes no new work after the deadline", async () => {
    let t = NOW;
    const { d, calls } = deps({
      finalize: async (slug) => {
        calls.push(`finalize:${slug}`);
        t += 60_000;
        return true;
      },
    });
    const out = await runTournamentBackstop({ now: new Date(NOW), clock: () => t, deadlineMs: NOW + 50_000 }, d);
    assert.deepEqual(calls, ["finalize:late-a"]);
    assert.equal(out.count, 1);
  });

  it("is registered under its cron name", () => {
    assert.equal(tournamentsBackstopTask(deps().d).name, "tournaments-backstop");
  });
});
