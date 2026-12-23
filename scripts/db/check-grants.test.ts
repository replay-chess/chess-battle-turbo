// check-grants: pure parts (snapshot parsing, comparison both ways, the matrix file) and the hand review of
// packages/db/sql/grants.matrix.json written as assertions (phase-13 plan §6.3; P13-D1's requests: replay_worker's exact
// DELETE set, replay_backup SELECT only). The database half is check-grants.int.test.ts.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  MATRIX_FILE,
  RUNTIME_ROLES,
  canonicalLetters,
  compareGrants,
  formatMatrix,
  matrixFromSnapshot,
  parseArgs,
  parseSnapshot,
  readMatrix,
  snapshotSql,
  type GrantsMatrix,
  type GrantsSnapshot,
} from "./check-grants";
import { ROOT } from "./apply-roles";

const MATRIX = readMatrix(path.join(ROOT, MATRIX_FILE));

function snapshotOf(m: GrantsMatrix): GrantsSnapshot {
  return { ...structuredClone(m), owned: [], elevated: [], missingRoles: [] };
}

const SAMPLE = [
  "SET",
  "snapshot|begin||",
  "role|replay_app||login",
  "role|replay_realtime||login",
  "role|replay_worker||login",
  "role|replay_backup||login",
  "setting|replay_app||statement_timeout=15s",
  "setting|replay_app|db:|work_mem=4MB",
  "database|database|replay_app|NT",
  "object|schemas|public|",
  "schemas|public|replay_app|A",
  "object|tables|users|",
  "object|tables|games|",
  "object|sequences|users_id_seq|",
  "tables|users|replay_app|DUSI",
  "tables|users|replay_backup|S",
  "columns|games.status|replay_realtime|US",
  "sequences|users_id_seq|replay_app|SA",
  "object|functions|schema_head()|",
  "functions|schema_head()|replay_app|X",
  "defaults|tables|replay_app|DELETE,INSERT,SELECT,UPDATE",
  "snapshot|end||",
].join("\n");

describe("parseSnapshot", () => {
  it("reads every kind, canonicalises letters and keeps objects without grants", () => {
    const s = parseSnapshot(SAMPLE);
    assert.equal(s.tables.users!.replay_app, "SIUD");
    assert.deepEqual(s.tables.games, {});
    assert.equal(s.columns["games.status"]!.replay_realtime, "SU");
    assert.equal(s.sequences.users_id_seq!.replay_app, "AS");
    assert.equal(s.functions["schema_head()"]!.replay_app, "X");
    assert.equal(s.defaults.tables.replay_app, "SIUD");
    assert.deepEqual(s.roles.replay_app.settings, ["db:work_mem=4MB", "statement_timeout=15s"]);
    assert.equal(s.roles.replay_app.login, true);
    assert.deepEqual(s.schemas.public, { replay_app: "A" });
  });

  it("refuses a partial output (no end marker)", () => {
    assert.throws(() => parseSnapshot(SAMPLE.replace("snapshot|end||", "")), /did not complete/);
  });

  it("collects missing roles, elevated attributes and ownership", () => {
    const s = parseSnapshot(
      ["snapshot|begin||", "missing_role|replay_backup||", "elevated|replay_app||createdb", "owned|relation users|replay_worker|", "member|replay_app|neon_superuser|", "snapshot|end||"].join("\n"),
    );
    assert.deepEqual(s.missingRoles, ["replay_backup"]);
    assert.deepEqual(s.elevated, ["replay_app: createdb"]);
    assert.deepEqual(s.owned, ["relation users is owned by replay_worker"]);
    assert.deepEqual(s.roles.replay_app.memberOf, ["neon_superuser"]);
  });

  it("the catalogue SQL is read-only and creates nothing (no temp objects: a read-only session refuses them)", () => {
    const sql = snapshotSql();
    assert.match(sql, /^SET default_transaction_read_only = on;/);
    assert.doesNotMatch(sql, /\b(CREATE|ALTER|DROP|GRANT|REVOKE|INSERT|UPDATE|DELETE)\s+(TEMP|TABLE|VIEW|ROLE|INTO|ON|FROM)\b/i);
    for (const r of RUNTIME_ROLES) assert.ok(sql.includes(`'${r}'`));
  });
});

describe("compareGrants", () => {
  it("the matrix compared with itself is clean", () => {
    assert.deepEqual(compareGrants(MATRIX, snapshotOf(MATRIX)), []);
  });

  it("a missing table privilege fails", () => {
    const s = snapshotOf(MATRIX);
    s.tables.users!.replay_app = "SIU";
    const f = compareGrants(MATRIX, s);
    assert.equal(f.length, 1);
    assert.equal(f[0]!.kind, "missing");
    assert.match(f[0]!.message, /replay_app lacks DELETE/);
  });

  it("an extra table privilege fails, also for a role the matrix gives nothing", () => {
    const s = snapshotOf(MATRIX);
    s.tables.users!.replay_realtime = "S";
    s.tables._prisma_migrations!.replay_app = "S";
    const f = compareGrants(MATRIX, s);
    assert.deepEqual(
      f.map((x) => [x.kind, x.object, x.role]),
      [
        ["extra", "_prisma_migrations", "replay_app"],
        ["extra", "users", "replay_realtime"],
      ],
    );
  });

  it("column grants are checked both ways", () => {
    const s = snapshotOf(MATRIX);
    s.columns["users.email"] = { replay_realtime: "S" };
    delete s.columns["users.gamesVersion"];
    const f = compareGrants(MATRIX, s);
    assert.ok(f.some((x) => x.kind === "extra" && x.object === "users.email" && x.role === "replay_realtime"));
    assert.ok(f.some((x) => x.kind === "missing" && x.object === "users.gamesVersion" && x.role === "replay_realtime"));
  });

  it("an unknown table (stale matrix) and a missing table both fail", () => {
    const s = snapshotOf(MATRIX);
    s.tables.brand_new = { replay_backup: "S" };
    delete s.tables.webhook_events;
    const kinds = compareGrants(MATRIX, s).map((x) => `${x.kind}:${x.object}`);
    assert.ok(kinds.includes("unknown-object:brand_new"));
    assert.ok(kinds.includes("missing-object:webhook_events"));
  });

  it("ownership, CREATE on public or the database, elevated attributes and memberships fail whatever the matrix says", () => {
    const s = snapshotOf(MATRIX);
    s.owned.push("relation games is owned by replay_worker");
    s.schemas.public!.replay_app = "AC";
    s.database.replay_worker = "NTC";
    s.elevated.push("replay_app: bypassrls");
    s.roles.replay_app.memberOf = ["neon_superuser"];
    const msgs = compareGrants(MATRIX, s).map((x) => x.message);
    assert.ok(msgs.some((m) => /owned by replay_worker/.test(m)));
    assert.ok(msgs.some((m) => /replay_app has CREATE on schema public/.test(m)));
    assert.ok(msgs.some((m) => /replay_worker has CREATE on the database/.test(m)));
    assert.ok(msgs.some((m) => /bypassrls/.test(m)));
    assert.ok(msgs.some((m) => /member of neon_superuser/.test(m)));
  });

  it("role settings, missing roles and default privileges are compared", () => {
    const s = snapshotOf(MATRIX);
    s.roles.replay_app.settings = s.roles.replay_app.settings.filter((x) => !x.startsWith("statement_timeout"));
    s.missingRoles.push("replay_backup");
    s.defaults.tables.replay_worker = "S";
    const msgs = compareGrants(MATRIX, s).map((x) => x.message);
    assert.ok(msgs.some((m) => /replay_app lacks setting statement_timeout=15s/.test(m)));
    assert.ok(msgs.some((m) => /role replay_backup does not exist/.test(m)));
    assert.ok(msgs.some((m) => /replay_worker has EXTRA SELECT/.test(m)));
  });
});

describe("the matrix file", () => {
  it("round-trips through formatMatrix and readMatrix unchanged", () => {
    const text = readFileSync(path.join(ROOT, MATRIX_FILE), "utf8");
    assert.equal(formatMatrix(MATRIX), text, "the committed file is exactly what --write-matrix writes");
    const again = matrixFromSnapshot(snapshotOf(MATRIX), MATRIX.source ?? "");
    assert.equal(formatMatrix(again), text);
  });

  it("readMatrix refuses unknown roles and bad letters", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "p13-d3-matrix-"));
    try {
      const bad = structuredClone(MATRIX) as unknown as { tables: Record<string, Record<string, string>> };
      bad.tables.users!.replay_admin = "S";
      bad.tables.games!.replay_app = "SQ";
      const file = path.join(dir, "m.json");
      writeFileSync(file, JSON.stringify(bad));
      assert.throws(() => readMatrix(file), /unknown role replay_admin.*|bad letters/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("canonicalLetters orders and de-duplicates", () => {
    assert.equal(canonicalLetters("tables", "DSSUI"), "SIUD");
    assert.equal(canonicalLetters("sequences", "SA"), "AS");
  });

  it("parseArgs: --url-env takes a NAME, never a URL; unknown arguments are refused", () => {
    assert.equal(parseArgs(["--url-env", "TEST_DATABASE_URL"]).urlEnv, "TEST_DATABASE_URL");
    assert.throws(() => parseArgs(["--url-env", "postgresql://x"]), /NAME/);
    assert.throws(() => parseArgs(["--nope"]), /unknown argument/);
    assert.equal(parseArgs(["--i-am-in-the-window"]).urlEnv, "PROD_DIRECT_URL");
  });
});

// ── the hand review, as assertions (what a reviewer of grants.matrix.json checks) ───────────────────────────────
function tablesFromSchema(): string[] {
  const schema = readFileSync(path.join(ROOT, "packages/db/prisma/schema.prisma"), "utf8");
  const out: string[] = [];
  for (const m of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const map = /@@map\("([^"]+)"\)/.exec(m[2]!);
    out.push(map ? map[1]! : m[1]!);
  }
  return out.sort();
}

describe("grants.matrix.json review", () => {
  const tables = MATRIX.tables;

  it("lists exactly the schema's tables plus _prisma_migrations (a new model means: regenerate and review)", () => {
    assert.deepEqual(Object.keys(tables).sort(), [...tablesFromSchema(), "_prisma_migrations"].sort());
  });

  it("no runtime role has TRUNCATE, REFERENCES or TRIGGER anywhere, nor CREATE on the schema or database", () => {
    for (const [t, cell] of Object.entries(tables)) for (const [r, l] of Object.entries(cell)) assert.doesNotMatch(l, /[TRG]/, `${r} on ${t}`);
    for (const r of RUNTIME_ROLES) {
      assert.doesNotMatch(MATRIX.schemas.public?.[r] ?? "", /C/);
      assert.doesNotMatch(MATRIX.database[r] ?? "", /C/);
      assert.equal(MATRIX.roles[r].login, true);
      assert.deepEqual(MATRIX.roles[r].memberOf, []);
    }
  });

  it("replay_app: DML on every table but _prisma_migrations (health reads it only through schema_head(), R4)", () => {
    for (const [t, cell] of Object.entries(tables)) assert.equal(cell.replay_app ?? "", t === "_prisma_migrations" ? "" : "SIUD", t);
    assert.deepEqual(MATRIX.functions["schema_head()"], { replay_app: "X" });
    assert.deepEqual(MATRIX.defaults.tables, { replay_app: "SIUD", replay_backup: "S" });
    assert.deepEqual(MATRIX.defaults.sequences, { replay_app: "AS", replay_backup: "S" });
  });

  it("replay_backup: SELECT on every table and sequence (incl. _prisma_migrations), nothing else (P13-D1)", () => {
    for (const [t, cell] of Object.entries(tables)) assert.equal(cell.replay_backup, "S", t);
    for (const [s, cell] of Object.entries(MATRIX.sequences)) assert.equal(cell.replay_backup, "S", s);
    for (const cell of Object.values(MATRIX.columns)) assert.equal(cell.replay_backup, undefined);
    for (const [f, cell] of Object.entries(MATRIX.functions)) if (f !== "review_progress_merge(p jsonb, patch jsonb, idx integer)") assert.equal(cell.replay_backup, undefined, f);
    assert.ok(MATRIX.roles.replay_backup.settings.includes("default_transaction_read_only=on"));
  });

  it("replay_worker's DELETE set is exactly the queue, the analysis tables, the pruned tables and the later phases' own tables (order.json re-run waiver)", () => {
    const del = Object.entries(tables)
      .filter(([, c]) => (c.replay_worker ?? "").includes("D"))
      .map(([t]) => t)
      .sort();
    assert.deepEqual(del, [
      // P3: the queue, the analysis tables, the pruned tables
      ...["jobs", "game_analyses", "player_reviews", "legend_comparisons", "rate_limit_buckets", "rate_limit_windows", "shares"],
      // P5, P6, P7, P9, P10 (named in order.json's rerunWaivers reason)
      "training_sessions",
      "weakness_snapshots",
      ...["coach_threads", "coach_messages", "coach_usage_days", "coach_spend_days", "coach_review_text_days"],
      "challenges",
      ...["notifications", "push_subscriptions", "username_history", "email_budget_days"],
    ].sort());
  });

  it("replay_worker never writes billing columns of users; replay_realtime never reads emails, billing columns or games.gameData", () => {
    const billing = ["subscriptionStatus", "plan", "planInterval", "currentPeriodEnd", "cancelAtPeriodEnd", "billingCustomerId", "billingProvider", "providerSubscriptionStatus", "moneyBackRefundedAt", "subscriptionId", "trial", "membershipEndedAt", "scheduledPlanKey"];
    assert.equal(tables.users!.replay_worker, undefined);
    for (const c of billing) assert.doesNotMatch(MATRIX.columns[`users.${c}`]?.replay_worker ?? "", /[IU]/, `users.${c}`);
    assert.equal(tables.users!.replay_realtime, undefined);
    for (const c of ["email", ...billing]) assert.equal(MATRIX.columns[`users.${c}`]?.replay_realtime, undefined, `users.${c}`);
    assert.doesNotMatch(tables.games!.replay_realtime ?? "", /S/);
    assert.equal(MATRIX.columns["games.gameData"]?.replay_realtime, undefined);
  });

  it("role settings match plan §6.3", () => {
    assert.deepEqual(MATRIX.roles.replay_app.settings, ["idle_in_transaction_session_timeout=30s", "lock_timeout=5s", "statement_timeout=15s"]);
    assert.deepEqual(MATRIX.roles.replay_realtime.settings, ["idle_in_transaction_session_timeout=10s", "lock_timeout=3s", "statement_timeout=5s"]);
    assert.ok(MATRIX.roles.replay_worker.settings.includes("statement_timeout=60s"));
    assert.deepEqual(MATRIX.roles.replay_backup.settings, ["default_transaction_read_only=on", "idle_in_transaction_session_timeout=0", "statement_timeout=0"]);
  });
});
