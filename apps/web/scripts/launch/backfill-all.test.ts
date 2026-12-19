// backfill-all (phase-13 plan §6.5, §12.1 row backfill-all; P13-D2): the step order per variant, a dry run writes
// nothing (database spy + no script run with --apply), the first failure stops the run, the host rules. The real run on
// a real database (synthetic old data restored and migrated) is in launch-tools.int.test.ts and the rehearsal.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { BACKFILL_STEP_IDS, readVariantFile, VARIANT_IDS, type LaunchVariant } from "./lib/variant";
import { BACKFILL_STEPS, stepsInOrder, type StepCommand, type StepContext } from "./lib/backfill-steps";
import { backfillAll, childEnv, parseArgs, selectSteps, type BackfillAllOptions, type RunCommandResult } from "./backfill-all";
import { STATE_SQL } from "./system-users";
import type { DbTarget } from "./lib/db-target";

const reportDir = mkdtempSync(path.join(tmpdir(), "rc-backfill-all-"));
after(() => rmSync(reportDir, { recursive: true, force: true }));

const LOCAL = "postgresql://u:pw@127.0.0.1:5432/newprod";

/** A database double: answers reads, records every call; writes are spied (a dry run must make none). */
/** Row lists (handles, e-mails, PGNs) answer empty; aggregates answer 0. */
const emptyLists = (sql: string): unknown[] => (/SELECT (p\."chessComHandle"|email FROM users|pgn, fen)/.test(sql) ? [] : [{ n: 0 }]);

function fakeDb(answer: (sql: string) => unknown[] = emptyLists) {
  const calls = { read: 0, writes: [] as string[] };
  const db = {
    async $queryRawUnsafe(sql: string) {
      calls.read++;
      return answer(sql);
    },
    async $queryRaw() {
      calls.read++;
      return [{ members: 0, games: 0 }];
    },
    async $executeRawUnsafe(sql: string) {
      calls.writes.push(sql.slice(0, 40));
      return 0;
    },
    async $executeRaw() {
      calls.writes.push("$executeRaw");
      return 0;
    },
    async $transaction() {
      calls.writes.push("$transaction");
      return [];
    },
    async $disconnect() {},
  };
  return { db: db as never, calls };
}

function opts(over: Partial<BackfillAllOptions> & { env?: Record<string, string | undefined> }): BackfillAllOptions {
  const runs: { script: string; args: readonly string[] }[] = [];
  return {
    apply: false,
    yesTo: new Set(),
    phase: "all",
    scriptDryRuns: false,
    lessonsReviewedBy: "launch-rehearsal",
    healthUrl: null,
    upstream: null,
    providerFixture: null,
    posthog: null,
    r2Dir: null,
    label: "t",
    reportDir,
    env: { PROD_DIRECT_URL: LOCAL, HASH_PEPPER: "x".repeat(40) },
    argv: [],
    log: () => undefined,
    ask: async () => false,
    run: async (c: StepCommand, args: readonly string[]): Promise<RunCommandResult> => {
      runs.push({ script: c.script, args });
      return { code: 0, tail: [] };
    },
    ...over,
    variant: over.variant ?? "early",
  } as BackfillAllOptions & { runs?: typeof runs };
}

describe("backfill-all: the registry and the order", () => {
  it("the registry is exactly BACKFILL_STEP_IDS in the plan's order, steps 16-19 after opening", () => {
    assert.deepEqual(stepsInOrder().map((s) => s.id), [...BACKFILL_STEP_IDS]);
    assert.deepEqual(BACKFILL_STEPS.map((s) => s.order), BACKFILL_STEPS.map((_, i) => i + 1));
    assert.deepEqual(BACKFILL_STEPS.filter((s) => s.phase === "after-open").map((s) => s.order), [16, 17, 18, 19]);
  });

  for (const id of VARIANT_IDS) {
    it(`variant ${id}: the steps follow §6.5 order and the variant's backfills (tournaments kept for AD-4's report)`, () => {
      const v = readVariantFile(id);
      const got = selectSteps(v, { phase: "all" }).map((s) => s.id);
      const want = BACKFILL_STEP_IDS.filter((x) => v.backfills.includes(x) || x === "tournaments");
      assert.deepEqual(got, want);
      for (let i = 1; i < got.length; i++) assert.ok(BACKFILL_STEP_IDS.indexOf(got[i]!) > BACKFILL_STEP_IDS.indexOf(got[i - 1]!));
    });
  }

  it("--phase, --from and --only select within the variant", () => {
    const v = readVariantFile("early");
    assert.deepEqual(selectSteps(v, { phase: "after-open" }).map((s) => s.id), ["milestones", "legacy-analysis", "first-imports", "posthog-alias"]);
    assert.equal(selectSteps(v, { phase: "window", from: "reconcile-billing" })[0]!.id, "reconcile-billing");
    assert.deepEqual(selectSteps(v, { phase: "all", only: new Set(["onboarding", "milestones"]) }).map((s) => s.id), ["onboarding", "milestones"]);
    assert.throws(() => selectSteps(v, { phase: "window", from: "milestones" }), /not a step of this variant and phase/);
  });

  it("AD-4: tournaments is not-in-variant under early, missing-script under a variant that lists it before P12's script exists", () => {
    const step = BACKFILL_STEPS.find((s) => s.id === "tournaments")!;
    const ctx = (backfills: string[]) => ({ variant: { id: "full", backfills } as unknown as LaunchVariant, window: false, env: {} }) as unknown as StepContext;
    assert.deepEqual(step.available!(ctx(readVariantFile("early").backfills)).ok, false);
    assert.equal((step.available!(ctx(readVariantFile("early").backfills)) as { status: string }).status, "not-in-variant");
    assert.equal((step.available!(ctx(readVariantFile("full").backfills)) as { status: string }).status, "missing-script");
  });

  it("the child env replaces every database URL with the target and drops the old one", () => {
    const target = { url: LOCAL } as DbTarget;
    const env = childEnv({ DATABASE_URL: "postgresql://x@elsewhere/y", OLD_DIRECT_URL: "postgresql://old", TEST_DATABASE_URL: "postgresql://t", KEEP: "1" }, target, { CLAIMS_BACKFILL_CONFIRM: "production" });
    assert.equal(env.DATABASE_URL, LOCAL);
    assert.equal(env.DIRECT_URL, LOCAL);
    assert.equal(env.PROD_DIRECT_URL, LOCAL);
    assert.equal(env.OLD_DIRECT_URL, undefined);
    assert.equal(env.TEST_DATABASE_URL, undefined);
    assert.equal(env.KEEP, "1");
    assert.equal(env.CLAIMS_BACKFILL_CONFIRM, "production");
  });
});

describe("backfill-all: runs", () => {
  it("a dry run issues no write and runs no script with --apply (database spy)", async () => {
    const f = fakeDb();
    const runs: string[][] = [];
    const r = await backfillAll(opts({ openDb: () => f.db, run: async (_c, a) => (runs.push([...a]), { code: 0, tail: [] }), scriptDryRuns: true, r2Dir: path.join(reportDir, "r2"), upstream: null, posthog: null }));
    assert.equal(r.code, 0);
    assert.deepEqual(f.calls.writes, []);
    assert.ok(f.calls.read > 0);
    assert.ok(runs.length > 0 && runs.every((a) => !a.includes("--apply")), "only dry-run arguments");
    assert.equal(r.steps["system-users"]!.status, "dry-run");
    assert.equal(r.steps.tournaments!.status, "not-in-variant");
    assert.equal(r.steps["clerk-claims"]!.status, "outside-party");
    assert.equal(r.steps["reconcile-billing"]!.status, "needs-option");
  });

  it("the first failing verification stops the run; later steps are not reached", async () => {
    const f = fakeDb((sql) => (sql === STATE_SQL ? [{ present: 1, notPrefixed: 0, activeDemo: 0 }] : emptyLists(sql)));
    const scripts: string[] = [];
    const r = await backfillAll(opts({ apply: true, yesTo: new Set(["all"]), openDb: () => f.db, run: async (c) => (scripts.push(c.script), { code: 0, tail: [] }) }));
    assert.equal(r.code, 1);
    assert.equal(r.steps["system-users"]!.status, "failed");
    assert.match(r.steps["system-users"]!.reason!, /verification/);
    assert.equal(r.steps["play-columns"]!.status, "not-reached");
    assert.deepEqual([...new Set(scripts)], ["scripts/launch/system-users.ts"]);
  });

  it("a script that exits non-zero stops the run at that step", async () => {
    const f = fakeDb((sql) => (sql === STATE_SQL ? [{ present: 2, notPrefixed: 0, activeDemo: 0 }] : [{ n: 0, expected: 0, actual: 0, nulls: 0 }]));
    const r = await backfillAll(
      opts({ apply: true, yesTo: new Set(["all"]), openDb: () => f.db, run: async (c, a) => ({ code: c.script.includes("play-columns") && a.includes("--apply") ? 1 : 0, tail: [] }) }),
    );
    assert.equal(r.code, 1);
    assert.equal(r.steps["system-users"]!.status, "ok");
    assert.equal(r.steps["play-columns"]!.status, "failed");
    assert.equal(r.steps.onboarding!.status, "not-reached");
  });

  it("without a yes the step is declined and the run stops (no --yes-to: the prompt decides)", async () => {
    const f = fakeDb();
    const scripts: string[][] = [];
    const r = await backfillAll(opts({ apply: true, openDb: () => f.db, ask: async () => false, run: async (_c, a) => (scripts.push([...a]), { code: 0, tail: [] }) }));
    assert.equal(r.code, 1);
    assert.equal(r.steps["system-users"]!.status, "declined");
    assert.ok(scripts.every((a) => !a.includes("--apply")));
  });

  it("a host outside BACKFILL_ALLOWED_HOSTS is refused before any connection (LAUNCH_ALLOWED_HOSTS does not count)", async () => {
    let opened = 0;
    const env = { PROD_DIRECT_URL: "postgresql://u:pw@db.example.test:5432/neondb", LAUNCH_ALLOWED_HOSTS: "db.example.test" };
    await assert.rejects(backfillAll(opts({ env, openDb: () => (opened++, fakeDb().db) })), /BACKFILL_ALLOWED_HOSTS/);
    await assert.rejects(backfillAll(opts({ env: { PROD_DIRECT_URL: "postgresql://u:pw@ep-x.us-east-1.aws.neon.tech/neondb", BACKFILL_ALLOWED_HOSTS: "ep-x.us-east-1.aws.neon.tech" } })), /i-am-in-the-window/);
    assert.equal(opened, 0);
  });

  it("no registered step is blocked on a listed production host (P2's play-columns and P3's opening-epd accept it)", () => {
    assert.deepEqual(BACKFILL_STEPS.filter((s) => s.windowBlocked !== null).map((s) => s.id), []);
  });

  it("on a listed production host a step whose script refuses that host blocks the run before anything is written", async () => {
    let opened = 0;
    const env = { PROD_DIRECT_URL: "postgresql://u:pw@db.example.test:5432/neondb", BACKFILL_ALLOWED_HOSTS: "db.example.test" };
    // The registry has no blocked step today; mark two the way a script without a listed-host path would be marked.
    const marked = BACKFILL_STEPS.filter((s) => s.id === "play-columns" || s.id === "opening-epd");
    assert.equal(marked.length, 2);
    for (const s of marked) s.windowBlocked = `${s.id} refuses listed hosts (test)`;
    let r: Awaited<ReturnType<typeof backfillAll>>;
    try {
      r = await backfillAll(opts({ apply: true, env, healthUrl: "https://next.example.test/api/health", openDb: () => (opened++, fakeDb().db) }));
    } finally {
      for (const s of marked) s.windowBlocked = null;
    }
    assert.equal(r.code, 1);
    assert.equal(opened, 0);
    assert.equal(r.steps["play-columns"]!.status, "blocked");
    assert.equal(r.steps["opening-epd"]!.status, "blocked");
    assert.equal(r.steps["system-users"]!.status, "not-reached");
    await assert.rejects(backfillAll(opts({ apply: true, env, yesTo: new Set(["all"]) })), /loopback rehearsals only/);
    await assert.rejects(backfillAll(opts({ env, upstream: "http://127.0.0.1:1" })), /loopback rehearsals only/);
  });

  it("parseArgs: dry run by default; --yes-to takes step ids or all; unknown steps and arguments are usage errors", () => {
    const d = parseArgs([]);
    assert.equal(d.apply, false);
    assert.equal(d.phase, "window");
    const a = parseArgs(["--apply", "--yes-to", "system-users,onboarding", "--from", "onboarding", "--phase", "all"]);
    assert.deepEqual([...a.yesTo], ["system-users", "onboarding"]);
    assert.equal(a.from, "onboarding");
    assert.throws(() => parseArgs(["--yes-to", "nope"]), /unknown step/);
    assert.throws(() => parseArgs(["--bogus"]), /unknown argument/);
    assert.throws(() => parseArgs(["--phase", "later"]), /--phase/);
  });
});
