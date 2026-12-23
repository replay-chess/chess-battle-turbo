// rehearse-local (phase-13 plan §8.9 R#0, §8.3, §8.10 R0/R4, §7.6; P13-K): the step tables, the commands they run, the
// loopback-only guard, the snapshot names and the report rule. The real runs (synthetic old database → new production,
// timed, twice, plus the drills) are the rehearsal itself: launch/reports/{rehearsal-local-1,rehearsal-local-2,
// rollback-drill-local,restore-drill-local}.json.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { LaunchGuardError } from "./lib/guard";
import { ReportValueError } from "./lib/report";
import {
  BUDGETS_MS,
  MODES,
  PROTECTED_DATABASES,
  RESTORE_DRILL_STEPS,
  ROLLBACK_DRILL_STEPS,
  RUN_STEPS,
  RehearsalUsageError,
  buildReport,
  legacyShapes,
  parseArchiveList,
  parseArgs,
  purgeCatalogue,
  resolveTargets,
  scrubPaths,
  snapshotName,
  stepCommand,
  stepsFor,
  windowTiming,
  writeRehearsalReport,
  type CommandContext,
  type StepResult,
} from "./rehearse-local";

const work = mkdtempSync(path.join(tmpdir(), "rc-rehearse-local-"));
after(() => rmSync(work, { recursive: true, force: true }));

const ctx = (over: Partial<CommandContext> = {}): CommandContext => ({
  work,
  label: "rehearsal-local-t",
  drift: true,
  upstream: "http://127.0.0.1:6910",
  posthog: "http://127.0.0.1:6911",
  lessonsReviewedBy: "launch-rehearsal",
  ...over,
});

const ids = (steps: readonly { id: string }[]) => steps.map((s) => s.id);
const indexOf = (id: string) => RUN_STEPS.findIndex((s) => s.id === id);

const LOCAL = (db: string) => `postgresql://postgres:pw@127.0.0.1:56900/${db}`;
const ENV = { OLD_DIRECT_URL: LOCAL("oldprod"), PROD_DIRECT_URL: LOCAL("newprod"), TRANSIT_DIRECT_URL: LOCAL("transit"), DRILL_DIRECT_URL: LOCAL("drill") };

describe("the run step table", () => {
  it("has unique ids in every mode", () => {
    for (const m of MODES) assert.equal(new Set(ids(stepsFor(m))).size, stepsFor(m).length, m);
  });

  it("rehearses every window step 2-12 and the after-opening steps 16-19, in window order", () => {
    const windows = RUN_STEPS.filter((s) => s.window !== null).map((s) => s.window as number);
    for (let w = 2; w <= 12; w++) assert.ok(windows.includes(w), `window step ${w}`);
    for (const w of [16, 17, 19]) assert.ok(windows.includes(w), `after-opening step ${w}`);
    assert.deepEqual(windows, [...windows].sort((a, b) => a - b), "window steps never go backwards");
  });

  it("does all preparation before the window and nothing of the window before step 2", () => {
    const firstWindow = RUN_STEPS.findIndex((s) => s.part !== "prep");
    assert.ok(RUN_STEPS.slice(0, firstWindow).every((s) => s.part === "prep" && s.window === null));
    assert.ok(RUN_STEPS.slice(firstWindow).every((s) => s.part !== "prep"));
    assert.equal(RUN_STEPS[firstWindow]?.id, "w2-dump-full");
  });

  it("orders the safety steps: drift before the dumps, prelaunch snapshot before the restore, C3 before migrate, verify before the postlaunch snapshot", () => {
    assert.ok(indexOf("drift-old") < indexOf("w2-dump-data"));
    assert.ok(indexOf("target-at-17") < indexOf("w3-target-check"));
    assert.ok(indexOf("roles-t3d") < indexOf("w3-snapshot-prelaunch"), "the T-3 d roles are part of the prelaunch-empty state");
    assert.ok(indexOf("w3-target-check") < indexOf("w3-snapshot-prelaunch"));
    assert.ok(indexOf("w3-snapshot-prelaunch") < indexOf("w4-restore"));
    assert.ok(indexOf("w4-restore") < indexOf("w5-verify-restored"));
    assert.ok(indexOf("w5-verify-restored") < indexOf("w6-confirm-c3"));
    assert.ok(indexOf("w6-confirm-c3") < indexOf("w7-migrate"));
    assert.ok(indexOf("w7-migrate") < indexOf("w8-roles"));
    assert.ok(indexOf("w8-roles") < indexOf("w8-check-grants"));
    assert.ok(indexOf("w8-check-grants") < indexOf("w9-backfills"));
    assert.ok(indexOf("w10-verify-upgraded") < indexOf("w11-snapshot-postlaunch"));
    assert.ok(indexOf("w10-old-untouched") < indexOf("w11-snapshot-postlaunch"));
    assert.ok(indexOf("w11-snapshot-postlaunch") < indexOf("w12-deploy-worker"), "no worker touches production before the postlaunch snapshot");
    assert.ok(indexOf("w12-deploy-worker") < indexOf("w12-seed-recurring"));
    assert.ok(indexOf("a16-19-backfills") < indexOf("a17-real-engine"));
    assert.ok(indexOf("a17-real-engine") < indexOf("a17-drain"));
  });

  it("puts the window's confirmations on every step that replaces production data", () => {
    for (const id of ["w4-restore", "w6-confirm-c3", "w7-migrate", "w9-backfills"]) assert.equal(RUN_STEPS[indexOf(id)]?.confirm, true, id);
    for (const s of [...RUN_STEPS, ...ROLLBACK_DRILL_STEPS]) {
      if (/restore/.test(s.id) && s.writes !== "none" && s.writes !== "worker") assert.equal(s.confirm, true, s.id);
    }
  });

  it("never lets the old database be written after it was built (the window only reads it)", () => {
    const writesOld = RUN_STEPS.filter((s) => s.writes === "old").map((s) => s.id);
    assert.deepEqual(writesOld, ["old-build"]);
    assert.ok(indexOf("old-fingerprint") > indexOf("old-build"));
  });

  it("runs the transit steps only on drift, the archive only with an age identity, the real engine only when asked", () => {
    for (const id of ["w2-transit-restore", "w2-transit-fixups", "w2-transit-drift"]) assert.equal(RUN_STEPS[indexOf(id)]?.when, "drift");
    assert.equal(RUN_STEPS[indexOf("w2-archive")]?.when, "archive");
    assert.equal(RUN_STEPS[indexOf("a17-real-engine")]?.when, "stockfish");
    assert.equal(RUN_STEPS[indexOf("a19-warm-parity")]?.when, "web");
    for (const id of ["w4-restore", "w5-verify-restored", "w7-migrate", "w9-backfills", "w10-verify-upgraded", "a17-drain"]) assert.equal(RUN_STEPS[indexOf(id)]?.when, undefined, id);
  });
});

describe("the drill step tables", () => {
  it("R4: stop, corrupt, detect (rc 1), restore postlaunch-ready, verify, grants, redeploy", () => {
    assert.deepEqual(ids(ROLLBACK_DRILL_STEPS.filter((s) => s.id.startsWith("r4-"))), ["r4-worker-stop", "r4-corrupt", "r4-detect", "r4-restore", "r4-verify", "r4-check-grants", "r4-redeploy"]);
    assert.equal(ROLLBACK_DRILL_STEPS.find((s) => s.id === "r4-detect")?.expectRc, 1);
  });

  it("R0: abort, old untouched, empty production from prelaunch-empty, target check, a next attempt", () => {
    assert.deepEqual(ids(ROLLBACK_DRILL_STEPS.filter((s) => s.id.startsWith("r0-"))), ["r0-abort", "r0-old-untouched", "r0-restore", "r0-target-check", "r0-retry"]);
  });

  it("the restore drill backs up through the worker, then restores the object with restore-drill.sh", () => {
    assert.deepEqual(ids(RESTORE_DRILL_STEPS), ["rd-worker", "rd-backup", "rd-object", "rd-drill"]);
  });
});

describe("the commands", () => {
  const all = [...RUN_STEPS, ...RESTORE_DRILL_STEPS, ...ROLLBACK_DRILL_STEPS];
  const commands = all.map((s) => [s.id, stepCommand(s.id, ctx())] as const).filter(([, c]) => c !== null);

  it("never claims the window (no --i-am-in-the-window) and never prints a URL on argv", () => {
    for (const [id, c] of commands) {
      assert.ok(!c!.argv.includes("--i-am-in-the-window"), id);
      assert.ok(!c!.argv.some((a) => /postgres(ql)?:\/\//.test(a)), id);
    }
  });

  it("answers every prompting --apply with the loopback-only scripted yes", () => {
    for (const [id, c] of commands) {
      const a = c!.argv;
      if (!a.includes("--apply")) continue;
      const tool = a[3] ?? "";
      if (/pg-tools\.ts$/.test(tool)) assert.ok(a.includes("--yes"), `${id}: pg-tools prompts`);
      if (/backfill-all\.ts$/.test(tool)) assert.deepEqual(a.slice(a.indexOf("--yes-to"), a.indexOf("--yes-to") + 2), ["--yes-to", "all"], id);
    }
  });

  it("restores the transit copy's data when the old schema drifted, the old database's otherwise", () => {
    const fromOf = (drift: boolean) => {
      const a = stepCommand("w2-dump-data", ctx({ drift }))!.argv;
      return a[a.indexOf("--from") + 1];
    };
    assert.equal(fromOf(true), "transit");
    assert.equal(fromOf(false), "old");
    const restore = stepCommand("w4-restore", ctx())!.argv;
    assert.equal(restore[restore.indexOf("--to") + 1], "new");
    assert.equal(restore[restore.indexOf("--in") + 1], path.join(work, "data.dump"));
  });

  it("keeps every dump, report and probe in the work directory (outside the repository)", () => {
    for (const [id, c] of commands) {
      for (const flag of ["--out", "--in", "--report-dir", "--r2-dir", "--provider-fixture"]) {
        const i = c!.argv.indexOf(flag);
        if (i >= 0) assert.ok(c!.argv[i + 1]?.startsWith(work), `${id} ${flag}`);
      }
    }
  });

  it("uses the fakes only through loopback options", () => {
    const a = stepCommand("w9-backfills", ctx())!.argv;
    assert.equal(a[a.indexOf("--upstream") + 1], "http://127.0.0.1:6910");
    assert.equal(a[a.indexOf("--posthog") + 1], "http://127.0.0.1:6911");
    assert.equal(a[a.indexOf("--phase") + 1], "window");
    assert.equal(stepCommand("a16-19-backfills", ctx())!.argv.includes("after-open"), true);
    const rec = stepCommand("w16-reconcile", ctx())!.argv;
    assert.equal(rec[rec.indexOf("--only") + 1], "reconcile-billing");
  });

  it("reads the targets by env name only (PROD_DIRECT_URL / OLD_DIRECT_URL), as the runbook does", () => {
    assert.deepEqual(stepCommand("w3-target-check", ctx())!.argv.slice(3), ["scripts/db/apply-roles.ts", "--url-env", "PROD_DIRECT_URL", "--read", "launch/sql/target-check.sql"]);
    assert.deepEqual(stepCommand("w8-check-grants", ctx())!.argv.slice(3), ["scripts/db/check-grants.ts", "--url-env", "PROD_DIRECT_URL"]);
    assert.ok(stepCommand("old-probe", ctx())!.argv.includes("OLD_DIRECT_URL"));
    assert.deepEqual(stepCommand("w12-seed-recurring", ctx())!.argv.slice(4), ["--apply", "--url-env", "PROD_DIRECT_URL"]);
    assert.ok(stepCommand("rd-backup", ctx())!.argv.includes("--backup-now"));
  });

  it("re-checks the rollback without writing a second launch.data_migrated audit row", () => {
    for (const id of ["r4-detect", "r4-verify"]) assert.ok(stepCommand(id, ctx())!.argv.includes("--no-audit"), id);
    assert.ok(!stepCommand("w10-verify-upgraded", ctx())!.argv.includes("--no-audit"), "the window's verify writes it");
  });

  it("has an implementation-side command or driver code for every step id (no unknown ids)", () => {
    const driverOnly = new Set(["reset", "old-fingerprint", "w2-archive", "w3-snapshot-prelaunch", "w6-confirm-c3", "w10-old-untouched", "w11-snapshot-postlaunch", "w12-deploy-worker", "a17-real-engine", "a17-drain", "a19-warm-parity", "rd-worker", "rd-object", "rd-drill", "r4-worker-stop", "r4-corrupt", "r4-restore", "r0-abort", "r0-old-untouched", "r0-restore"]);
    for (const s of all) assert.ok(stepCommand(s.id, ctx()) !== null || driverOnly.has(s.id), s.id);
  });
});

describe("targets", () => {
  it("accepts four distinct loopback databases on one server", () => {
    const t = resolveTargets(ENV);
    assert.deepEqual(t.dbs, { old: "oldprod", new: "newprod", transit: "transit", drill: "drill" });
    assert.equal(t.server, "127.0.0.1:56900");
    assert.equal(new URL(t.adminUrl).pathname, "/postgres");
  });

  it("refuses a Neon or any other non-loopback host, before anything connects", () => {
    for (const host of ["ep-x-123.us-east-1.aws.neon.tech", "db.example.com", "10.0.0.5"]) {
      assert.throws(() => resolveTargets({ ...ENV, PROD_DIRECT_URL: `postgresql://u:p@${host}:5432/neondb` }), LaunchGuardError, host);
    }
    assert.throws(() => resolveTargets({ ...ENV, OLD_DIRECT_URL: "postgresql://u:p@127.0.0.1:56900/oldprod?host=db.example.com" }), LaunchGuardError);
  });

  it("refuses a missing URL, a protected database, a duplicate database and two servers", () => {
    assert.throws(() => resolveTargets({ ...ENV, DRILL_DIRECT_URL: undefined }), LaunchGuardError);
    for (const db of PROTECTED_DATABASES) assert.throws(() => resolveTargets({ ...ENV, TRANSIT_DIRECT_URL: LOCAL(db) }), LaunchGuardError, db);
    assert.throws(() => resolveTargets({ ...ENV, DRILL_DIRECT_URL: LOCAL("transit") }), LaunchGuardError);
    assert.throws(() => resolveTargets({ ...ENV, DRILL_DIRECT_URL: "postgresql://postgres:pw@127.0.0.1:5432/drill" }), LaunchGuardError);
  });

  it("names the snapshots after the target database", () => {
    assert.equal(snapshotName("newprod", "prelaunch"), "newprod_prelaunch_empty");
    assert.equal(snapshotName("newprod", "postlaunch"), "newprod_postlaunch_ready");
    assert.throws(() => snapshotName("x".repeat(50), "postlaunch"), LaunchGuardError);
  });
});

describe("arguments", () => {
  const base = ["--label", "rehearsal-local-1", "--work", work, "--upstream", "http://127.0.0.1:6910", "--posthog", "http://127.0.0.1:6911"];

  it("parses a run", () => {
    const o = parseArgs(["run", ...base]);
    assert.equal(o.mode, "run");
    assert.equal(o.stockfishGames, 0);
    assert.equal(o.reportDir.endsWith(path.join("launch", "reports")), true);
  });

  it("refuses a work dir inside the repository, a non-loopback fake, a missing mode and the real engine without hooks", () => {
    assert.throws(() => parseArgs(["run", ...base.slice(0, 2), "--work", path.resolve("."), ...base.slice(4)]));
    assert.throws(() => parseArgs(["run", ...base.slice(0, 4), "--upstream", "https://payments.example.test", "--posthog", "http://127.0.0.1:6911"]), RehearsalUsageError);
    assert.throws(() => parseArgs(["launch", ...base]), RehearsalUsageError);
    assert.throws(() => parseArgs(["run", ...base, "--stockfish-games", "5"]), RehearsalUsageError);
    assert.throws(() => parseArgs(["run", ...base, "--stockfish-games", "50"]), RehearsalUsageError);
  });

  it("needs the identity, the mirror and a worker hook for the restore drill, both hooks for the rollback drill", () => {
    assert.throws(() => parseArgs(["restore-drill", "--label", "restore-drill-local", "--work", work]), RehearsalUsageError);
    assert.throws(() => parseArgs(["rollback-drill", "--label", "rollback-drill-local", "--work", work]), RehearsalUsageError);
  });
});

describe("archive listings", () => {
  it("counts TOC entries, TABLE DATA and SEQUENCE SET lines only", () => {
    const text = ";\n; Archive created\n215; 1259 16390 TABLE public users postgres\n3390; 0 16390 TABLE DATA public users postgres\n3401; 0 0 SEQUENCE SET public users_id_seq postgres\n";
    assert.deepEqual(parseArchiveList(text), { entries: 3, tableData: 1, sequenceSets: 1 });
  });
});

describe("the catalogue purge (D-K3)", () => {
  it("posts the versioned body with the internal token to the local web only", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ data: { revalidated: ["catalog-version"] } }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await purgeCatalogue("http://127.0.0.1:5900", { INTERNAL_API_SECRET: "t" }, fake);
    assert.deepEqual(r, { status: 200, tags: 1 });
    assert.equal(calls[0]?.url, "http://127.0.0.1:5900/api/internal/revalidate");
    assert.deepEqual(JSON.parse(String(calls[0]?.init.body)), { v: 1, tags: ["catalog-version"] });
    await assert.rejects(() => purgeCatalogue("https://www.playchess.tech", { INTERNAL_API_SECRET: "t" }, fake), LaunchGuardError);
    assert.equal(calls.length, 1);
  });
});

describe("the report", () => {
  const result = (id: string, window: number | null, startedAt: string, durationMs: number, ok = true): StepResult => ({ id, window, status: ok ? "ok" : "failed", ok, startedAt, durationMs, rc: 0, detail: null });

  it("times the window from the first step 2 start to the last step 11 end", () => {
    const r = [
      result("prep", null, "2026-12-16T10:00:00Z", 60_000),
      result("w2", 2, "2026-12-16T10:01:00Z", 2_000),
      result("w5", 5, "2026-12-16T10:01:02Z", 1_000),
      result("w11", 11, "2026-12-16T10:01:10Z", 500),
      result("w12", 12, "2026-12-16T10:02:00Z", 9_000),
    ];
    assert.deepEqual(windowTiming(r), { stepsMs: 3_500, wallMs: 10_500 });
  });

  it("is a pass only when every step passed, and keeps the budget verdict", () => {
    const pass = buildReport({ mode: "run", label: "rehearsal-local-t" }, [result("w2", 2, "2026-12-16T10:00:00Z", 1_000)], {}, 1_000);
    assert.equal(pass.result, "pass");
    assert.equal(pass.rehearsal, "R0-local");
    assert.equal(pass.data, "synthetic");
    assert.equal((pass.window as { withinBudget: boolean }).withinBudget, true);
    assert.equal((pass.window as { budgetMs: number }).budgetMs, BUDGETS_MS.window2to11);
    const fail = buildReport({ mode: "run", label: "rehearsal-local-t" }, [result("w2", 2, "2026-12-16T10:00:00Z", 1_000, false)], {}, 1_000);
    assert.equal(fail.result, "fail");
  });

  it("never claims the owner's rehearsal 0 (preflight P2 accepts only rehearsal R0 on the real dump)", () => {
    for (const m of MODES) {
      const r = buildReport({ mode: m, label: "x" }, [], {}, 0);
      assert.notEqual(r.rehearsal, "R0");
    }
  });

  it("reads the B1/B2 anomaly classes (plan 12.4) from the play-columns line, numbers only", () => {
    const log = 'x\n    │ [backfill] applied: {"rows":378,"players":513,"truncated":4,"mateFixed":4,"colorUnknown":15,"byMode":{"BOT":112,"FRIEND":145}}\n';
    assert.deepEqual(legacyShapes(log), { rows: 378, players: 513, truncated: 4, mateFixed: 4, colorUnknown: 15, byMode: { BOT: 112, FRIEND: 145 } });
    assert.equal(legacyShapes("nothing here"), null);
  });

  it("keeps local paths and the user name out of the step details", () => {
    const d = scrubPaths(`probe ok: written to ${work}/old-db-probe.txt; report /home/someone/x/launch/reports/a.json ../../../.config/replay-chess/k/r.json`, work, "/home/someone");
    assert.ok(!d.includes(work) && !d.includes("someone") && !d.includes(".config"), d);
    assert.match(d, /work\/old-db-probe\.txt/);
  });

  it("writes counts and timings, and refuses anything that could be a row value", () => {
    const file = writeRehearsalReport(work, "rehearsal-local-t", buildReport({ mode: "run", label: "rehearsal-local-t" }, [result("w2", 2, "2026-12-16T10:00:00Z", 1_000)], { old: { users: 104 } }, 1_000));
    const j = JSON.parse(readFileSync(file, "utf8")) as { counts: { old: { users: number } } };
    assert.equal(j.counts.old.users, 104);
    assert.throws(() => writeRehearsalReport(work, "x", { label: "x", email: "someone@test.invalid" }), ReportValueError);
    assert.throws(() => writeRehearsalReport(work, "x", { label: "x", detail: "postgresql://u:p@127.0.0.1/x" }), ReportValueError);
    assert.throws(() => writeRehearsalReport(work, "x", { rehearsal: "R0" }), RehearsalUsageError);
    assert.throws(() => writeRehearsalReport(work, "x", { data: "real" }), RehearsalUsageError);
  });
});
