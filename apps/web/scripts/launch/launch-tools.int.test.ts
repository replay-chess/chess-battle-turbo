// The launch data path and tools on real databases (phase-13 plan §6.4, §6.5, §8.4, §8.5; P13-D2). Needs
// TEST_DATABASE_URL on a LOOPBACK Postgres whose role may create databases; skips without it (repo convention). The
// pg_dump / pg_restore / psql part also needs the tools (`LAUNCH_PSQL`, locally the container's binaries through docker
// exec, as the harness exports it) and skips without them.
//
// Data: the SYNTHETIC old database (synthetic-old-db.ts: the 17 baseline migrations + generated rows from real repo
// games and the opening TSVs). The new database gets it exactly as the window does: data-only restore at migration 17
// (which fails on the synthetic drift), the §8.4 transit path, verify `restored`, `migrate deploy` of every folder; then
// the launch tools run with their outside parties replaced by the upstream mock (its billing fake) and the PostHog sink,
// and backfill-all applies real backfill scripts with a scripted loopback yes. Scratch databases are dropped at the end.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { createUpstreamServer } from "../../e2e/mocks/upstream-server";
import { createPosthogSink } from "../../e2e/mocks/posthog-sink";
import { assertDbTargetAllowed } from "./lib/guard";
import { openDb, resolveTarget, rows, scalarInt, withDatabase } from "./lib/db-target";
import { driftAgainstBaseline, dumpDataOnly, dumpFull, hasDrift, migrateDeploy, pgTools, restoreDataOnly, restoreFull, runSqlFile } from "./lib/pg-tools";
import { localBillingEnv, localBillingRequestProvider, seedLocalBilling } from "./lib/billing-reconcile";
import { REPO_ROOT } from "./lib/variant";
import { buildOldDatabase } from "./synthetic-old-db";
import { verifyCounts } from "./verify-counts";
import { main as systemUsersMain } from "./system-users";
import { main as reconcileMain } from "./reconcile-billing";
import { main as posthogMain } from "./posthog-alias";
import { main as auditNoteMain } from "./audit-note";
import { backfillAll, runCommand } from "./backfill-all";

const BASE = process.env.TEST_DATABASE_URL;
if (BASE) assert.equal(assertDbTargetAllowed(BASE, { env: {}, argv: [] }).kind, "loopback", "integration tests run on a loopback database only");
const tools = (() => {
  if (!BASE) return false;
  const t = pgTools();
  const r = spawnSync(t.restore[0]!, [...t.restore.slice(1), "--version"], { encoding: "utf8" });
  return r.status === 0 && /pg_restore \(PostgreSQL\) 1[5-9]/.test(r.stdout);
})();

const tag = `${process.pid}_${Date.now() % 100000}`;
const DB = { old: `p13_d2_lt_old_${tag}`, new: `p13_d2_lt_new_${tag}`, transit: `p13_d2_lt_transit_${tag}`, scratch: `p13_d2_lt_scratch_${tag}` };
const work = mkdtempSync(path.join(tmpdir(), "rc-launch-tools-"));
const url = (db: string) => withDatabase(BASE!, db);
const ENV = () => ({ OLD_DIRECT_URL: url(DB.old), PROD_DIRECT_URL: url(DB.new), TRANSIT_DIRECT_URL: url(DB.transit), DRILL_DIRECT_URL: url(DB.scratch) });
const T = (role: "old" | "new" | "transit" | "drill") => resolveTarget(role, { env: ENV(), argv: [] });
let admin: ReturnType<typeof openDb>;
const fixture = path.join(work, "provider-fixture.json");

async function recreate(name: string, template?: string) {
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.$executeRawUnsafe(`CREATE DATABASE ${name}${template ? ` TEMPLATE ${template}` : ""}`);
}

async function withDb<X>(db: string, fn: (c: ReturnType<typeof openDb>) => Promise<X>): Promise<X> {
  const c = openDb({ url: url(db) });
  try {
    return await fn(c);
  } finally {
    await c.$disconnect();
  }
}

describe("launch data path and tools (real databases)", { skip: BASE ? false : "TEST_DATABASE_URL is not set", timeout: 600_000 }, () => {
  before(async () => {
    admin = openDb({ url: BASE! });
    await recreate(DB.old);
    await buildOldDatabase({ seed: 13, anchor: new Date(new Date().toISOString().slice(0, 10)), env: ENV(), providerFixture: fixture, log: () => undefined });
  });

  after(async () => {
    if (admin) {
      for (const d of Object.values(DB)) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`).catch(() => undefined);
      await admin.$disconnect();
    }
    rmSync(work, { recursive: true, force: true });
  });

  it("window data path: the data-only restore at 17 fails on the drift, the transit path fixes it, verify restored passes, migrate deploy applies the rest", { skip: tools ? false : "no pg_dump/pg_restore/psql 15+ (LAUNCH_PSQL)" }, async () => {
    await recreate(DB.new);
    migrateDeploy(T("new"), "baseline");
    const direct = path.join(work, "old-data.dump");
    await dumpDataOnly(T("old"), direct);
    await assert.rejects(restoreDataOnly(T("new"), direct), /column "lastSeenAt" of relation "users" does not exist/);
    assert.equal(await withDb(DB.new, (c) => scalarInt(c, `SELECT count(*)::int FROM users`)), 0, "the failed restore left nothing (one transaction)");

    const drift = await driftAgainstBaseline(T("old"), T("drill"));
    assert.deepEqual([drift.extraColumns, drift.extraIndexes], [["users.lastSeenAt"], ["users_lastSeenAt_idx"]]);
    await recreate(DB.transit);
    const full = path.join(work, "old-full.dump");
    await dumpFull(T("old"), full);
    await restoreFull(T("transit"), full);
    const out = runSqlFile(T("transit"), path.join(REPO_ROOT, "launch/sql/transit-fixups.sql"));
    assert.match(out, /transit_matches_17\|t/);
    assert.match(runSqlFile(T("transit"), path.join(REPO_ROOT, "launch/sql/transit-fixups.sql")), /drift_users_lastSeenAt_dropped\|already/, "idempotent");
    assert.equal(hasDrift(await driftAgainstBaseline(T("transit"), T("drill"))), false);
    const transitData = path.join(work, "transit-data.dump");
    await dumpDataOnly(T("transit"), transitData);
    await restoreDataOnly(T("new"), transitData);

    const restored = await verifyCounts({ mode: "launch", stage: "restored", label: "lt-restored", reportDir: work, audit: false, variant: "early", env: ENV(), argv: [], log: () => undefined });
    assert.deepEqual(restored.result.failures, []);
    migrateDeploy(T("new"), "all");
    const head = await withDb(DB.new, (c) => rows<{ head: string }>(c, `SELECT head FROM schema_head()`));
    // migrate deploy applies every folder: the head is the newest one (M13b, or a later branch's such as the billing
    // migrations of 2026-12-23).
    const folders = readdirSync(path.join(REPO_ROOT, "packages/db/prisma/migrations"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    assert.equal(head[0]!.head, folders.at(-1));
    assert.ok(head[0]!.head >= "20261216100100_m13b_schema_head_fn");
  });

  it("system-users (B-L1) applies once, verifies, and a second run changes nothing", async () => {
    if (!tools) {
      await recreate(DB.new, DB.old);
      migrateDeploy(T("new"), "all");
    }
    const env = ENV();
    const prev = process.env.PROD_DIRECT_URL;
    process.env.PROD_DIRECT_URL = env.PROD_DIRECT_URL;
    try {
      const out: string[] = [];
      assert.equal(await systemUsersMain(["--apply"], (s) => out.push(s)), 0);
      assert.ok(out.some((l) => /applied {2}2 prefixed, 1 deactivated/.test(l)));
      const again: string[] = [];
      assert.equal(await systemUsersMain(["--apply"], (s) => again.push(s)), 0);
      assert.ok(again.some((l) => /applied {2}0 prefixed, 0 deactivated/.test(l)));
    } finally {
      if (prev === undefined) delete process.env.PROD_DIRECT_URL;
      else process.env.PROD_DIRECT_URL = prev;
    }
    const sys = await withDb(DB.new, (c) => rows<{ code: string; g: string; a: boolean }>(c, `SELECT code, "googleId" AS g, "isActive" AS a FROM users WHERE code IN ('CHESS_BOT_001', 'DEMO_PLAYER_001') ORDER BY code`));
    assert.deepEqual(sys.map((s) => [s.code, s.g, s.a]), [["CHESS_BOT_001", "system:chess_bot_001", true], ["DEMO_PLAYER_001", "system:demo_player_001", false]]);
  });

  it("reconcile-billing (B-L2) finds the two provider differences through the billing registry, applies them with the compare-and-set, re-reads 0", async () => {
    const up = createUpstreamServer();
    await new Promise<void>((r) => up.server.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(up.server.address() as { port: number }).port}`;
    // The compare-and-set resolves the catalogue from process.env (lib/billing/products.ts), as in the CLI where the env
    // passed in IS process.env: the local billing names go there for this test, and are restored after.
    const billingEnv = await localBillingEnv(base, {});
    const saved = Object.fromEntries(Object.keys(billingEnv).map((k) => [k, process.env[k]]));
    Object.assign(process.env, billingEnv);
    try {
      assert.equal(await seedLocalBilling(base, fixture), 18, "the live synthetic subscriptions (3 ended ones are gone at the provider)");
      const env = { ...ENV(), ...billingEnv };
      const dry: string[] = [];
      assert.equal(await reconcileMain(["--json"], env, (s) => dry.push(s)), 0);
      assert.deepEqual(JSON.parse(dry.at(-1)!), { checked: 18, ended: 3, differences: 2, fields: { subscriptionStatus: 1, cancelAtPeriodEnd: 1, currentPeriodEnd: 1 }, changed: 0, left: 2, failedReads: 0 });
      const applied: string[] = [];
      assert.equal(await reconcileMain(["--apply", "--json"], env, (s) => applied.push(s)), 0);
      const sum = JSON.parse(applied.at(-1)!) as { changed: number; left: number };
      assert.deepEqual([sum.changed, sum.left], [2, 0]);
      const audit = await withDb(DB.new, (c) => scalarInt(c, `SELECT count(*)::int FROM audit_logs WHERE action = 'backfill.reconcile_billing'`));
      assert.equal(audit, 1);
      const name = await localBillingRequestProvider();
      assert.ok(up.state.requests.filter((r) => r.provider === name).length >= 21 * 3);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      up.server.close();
    }
  });

  it("posthog-alias (B-L3) sends one alias and one $set per non-system user who allows analytics to the sink, and one audit row", async () => {
    const sink = createPosthogSink();
    const port = await sink.listen(0, "127.0.0.1");
    try {
      const origin = `http://127.0.0.1:${port}`;
      const env = { ...ENV(), POSTHOG_HOST: origin, POSTHOG_API_HOST: origin, POSTHOG_PROJECT_KEY: "phc_local_sink", POSTHOG_PROJECT_ID: "1", POSTHOG_PERSONAL_API_KEY: "phx_local_sink" };
      const people = await withDb(DB.new, (c) => scalarInt(c, `SELECT count(*)::int FROM users WHERE "googleId" NOT LIKE 'system:%'`));
      assert.equal(people, 102);
      // The old site's PostHog persons: every admin and every other non-system user (the rest never sent an event).
      const old = await withDb(DB.new, (c) =>
        rows<{ g: string; admin: boolean }>(c, `SELECT "googleId" AS g, (role = 'ADMIN') AS admin FROM users WHERE "googleId" NOT LIKE 'system:%' AND "googleId" <> '' ORDER BY id`),
      );
      const persons = old.filter((x, i) => x.admin || i % 2 === 0);
      // Everyone allows analytics but one old PostHog person, who said no: nothing is sent for that account.
      const refused = persons.find((x) => !x.admin)!;
      await withDb(DB.new, (c) =>
        rows(
          c,
          `INSERT INTO user_settings ("userId", consent, "updatedAt")
           SELECT id, jsonb_build_object('v', 1, 'analytics', "googleId" <> '${refused.g}', 'replay', false, 'marketing', false, 'at', '2026-12-16T00:00:00.000Z', 'source', 'banner'), now()
             FROM users WHERE "googleId" NOT LIKE 'system:%'
           ON CONFLICT ("userId") DO UPDATE SET consent = EXCLUDED.consent RETURNING "userId"`,
        ),
      );
      const known = persons.filter((x) => x.g !== refused.g);
      await fetch(`${origin}/batch/`, { method: "POST", body: JSON.stringify({ api_key: "phc_old", batch: persons.map((x) => ({ event: "$pageview", distinct_id: x.g })) }) });
      assert.equal(await posthogMain(["--apply"], env, () => undefined), 0);
      const aliases = sink.events.filter((e) => e.event === "$create_alias");
      assert.equal(aliases.length, known.length, "only users who already are PostHog persons and allow analytics");
      assert.ok(known.length < people);
      assert.deepEqual(new Set(aliases.map((e) => (e.properties as { alias: string }).alias)), new Set(known.map((x) => x.g)));
      assert.equal(sink.events.filter((e) => e.event === "$set" && (e.properties.$set as { is_internal?: boolean }).is_internal).length, 3, "the three admins are internal");
      const refs = new Set(await withDb(DB.new, (c) => rows<{ r: string }>(c, `SELECT "referenceId" AS r FROM users`)).then((x) => x.map((y) => y.r)));
      assert.ok(aliases.every((e) => refs.has(String(e.distinct_id))), "distinct ids are the new referenceIds");
      const [audit] = await withDb(DB.new, (c) => rows<{ meta: unknown }>(c, `SELECT meta FROM audit_logs WHERE action = 'backfill.posthog_alias' ORDER BY id DESC LIMIT 1`));
      assert.deepEqual(audit!.meta, { users: people - 1, persons: known.length, events: known.length * 2 });
    } finally {
      sink.server.close();
    }
  });

  it("audit-note writes one SYSTEM row with the counts only", async () => {
    const prev = process.env.PROD_DIRECT_URL;
    process.env.PROD_DIRECT_URL = ENV().PROD_DIRECT_URL;
    try {
      assert.equal(await auditNoteMain(["--action", "backup.restore_drill", "--meta", "tables=52", "--meta", "ok=true", "--apply"], () => undefined), 0);
    } finally {
      if (prev === undefined) delete process.env.PROD_DIRECT_URL;
      else process.env.PROD_DIRECT_URL = prev;
    }
    const [row] = await withDb(DB.new, (c) => rows<{ category: string; meta: unknown }>(c, `SELECT category::text, meta FROM audit_logs WHERE action = 'backup.restore_drill'`));
    assert.deepEqual(row, { category: "SYSTEM", meta: { ok: true, tables: 52 } });
  });

  it("backfill-all: a dry run counts every step of the variant without writing; an apply with the loopback yes runs real scripts and verifies each", async () => {
    const before = await withDb(DB.new, (c) => scalarInt(c, `SELECT count(*)::int FROM audit_logs`));
    const lines: string[] = [];
    const common = {
      yesTo: new Set<string>(),
      phase: "window" as const,
      scriptDryRuns: false,
      lessonsReviewedBy: "launch-rehearsal",
      healthUrl: null,
      upstream: null,
      providerFixture: null,
      posthog: null,
      r2Dir: path.join(work, "r2"),
      reportDir: work,
      // The loopback host the test databases really have: ci.yml's service URL says localhost, the local harness
      // 127.0.0.1 (a fixed "127.0.0.1" refused catalog-keys on the runner: CI run 51599256550).
      env: { ...process.env, ...ENV(), BACKFILL_ALLOWED_HOSTS: new URL(url(DB.new)).hostname, HASH_PEPPER: "a".repeat(64) },
      argv: [],
      log: (s: string) => lines.push(s),
      ask: async () => false,
      run: (c: Parameters<typeof runCommand>[0], a: readonly string[], e: Parameters<typeof runCommand>[2]) => runCommand(c, a, e, (s) => lines.push(s)),
      variant: "early" as const,
    };
    const dry = await backfillAll({ ...common, apply: false, label: "lt-dry" });
    assert.equal(dry.code, 0);
    for (const id of ["system-users", "play-columns", "onboarding", "linked-accounts", "opening-epd", "catalog-keys", "account-backfills", "bank-weakness"]) assert.equal(dry.steps[id]!.status, "dry-run", id);
    assert.equal(dry.steps["play-columns"]!.count!.gamesWithoutMode, 378);
    assert.equal(await withDb(DB.new, (c) => scalarInt(c, `SELECT count(*)::int FROM audit_logs`)), before, "the dry run wrote nothing");

    const only = new Set(["onboarding", "trial-ledger", "linked-accounts", "opening-epd", "catalog-keys", "account-backfills"] as const);
    const applied = await backfillAll({ ...common, apply: true, yesTo: new Set(["all"]), only, label: "lt-apply" });
    assert.equal(applied.code, 0, lines.filter((l) => /FAILED|verify/.test(l)).join("\n"));
    for (const id of only) assert.equal(applied.steps[id]!.status, "ok", id);
    assert.equal(applied.steps["linked-accounts"]!.verify!.invalidHandles, 1);
    assert.equal(applied.steps["linked-accounts"]!.verify!.links, 30);
    assert.equal(applied.steps["opening-epd"]!.verify!.epdNull, 0);
    assert.equal(applied.steps["account-backfills"]!.verify!.withoutUsername, 0);
  });
});
