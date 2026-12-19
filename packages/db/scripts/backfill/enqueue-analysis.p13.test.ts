// enqueue-analysis --entitled-only --budget p4 (phase-13 plan §6.5 step 17, D14; P13-D2): the budget names and
// defaults, the launch selection's statement, and the host rule of the launch run. The selection on real rows (the
// synthetic old database restored, migrated and backfilled) runs in apps/web/scripts/launch/launch-tools.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { budgetShortfallSql, BUDGET_USED_STATUSES, entitledCandidatesSql, parseBudget, P4_EAGER_DEFAULT, P4_EAGER_TRIAL_DEFAULT, resolveLaunchTarget } from "./enqueue-analysis";

describe("enqueue-analysis (P13 launch flags)", () => {
  it("--budget p4: 50 for members, 20 for trialists, from the worker's IMPORT_ANALYSE_EAGER(_TRIAL) names", () => {
    assert.equal(parseBudget(undefined), null);
    assert.deepEqual(parseBudget("p4", {}), { member: P4_EAGER_DEFAULT, trial: P4_EAGER_TRIAL_DEFAULT });
    assert.deepEqual([P4_EAGER_DEFAULT, P4_EAGER_TRIAL_DEFAULT], [50, 20]);
    assert.deepEqual(parseBudget("p4", { IMPORT_ANALYSE_EAGER: "30", IMPORT_ANALYSE_EAGER_TRIAL: "5" }), { member: 30, trial: 5 });
    assert.deepEqual(parseBudget("p4", { IMPORT_ANALYSE_EAGER: "lots", IMPORT_ANALYSE_EAGER_TRIAL: "-1" }), { member: 50, trial: 20 });
    assert.throws(() => parseBudget("p5"), /--budget must be p4/);
  });

  it("the launch selection: entitled non-system members, per-member rank inside (cap − used), one row per game, newest first", () => {
    const s = entitledCandidatesSql({ budget: { member: 50, trial: 20 }, limit: 5000, since: null });
    assert.match(s.sql, /COALESCE\(u\."subscriptionStatus" = 'active'/, "the web's entitlement predicate in SQL (entitled-sql.ts)");
    assert.match(s.sql, /"googleId" NOT LIKE 'system:%'/);
    assert.match(s.sql, /row_number\(\) OVER \(PARTITION BY gp\."userId" ORDER BY g\."completedAt" DESC, g\.id DESC\)/);
    assert.match(s.sql, /rk <= room/);
    assert.match(s.sql, /DISTINCT ON \(id\)/);
    assert.match(s.sql, /ORDER BY "completedAt" DESC, id DESC/);
    assert.match(s.sql, /"trialStartedAt" <= .* < u\."trialEndsAt"/s, "trialists get the trial cap while inside the trial");
    assert.ok(s.values.includes(50) && s.values.includes(20) && s.values.includes(5000));
    for (const st of BUDGET_USED_STATUSES) assert.ok(s.values.includes(st), `${st} uses the budget`);
    assert.ok(s.values.includes("p3Seed"), "seeded fixtures stay excluded");
    const unbudgeted = entitledCandidatesSql({ budget: null, limit: 200, since: new Date("2026-10-01T00:00:00Z") });
    assert.match(unbudgeted.sql, /"completedAt" >= /);
    assert.match(budgetShortfallSql({ member: 50, trial: 20 }).sql, /count\(DISTINCT "userId"\)::int AS members/);
    assert.equal(JOB_PRIORITY.BACKLOG, 10, "the batch insert keeps priority BACKLOG");
  });

  it("host rule: the launch run also accepts a host listed in BACKFILL_ALLOWED_HOSTS (no tripwire); the dev run does not", () => {
    const prod = "postgresql://u:p@ep-prod.us-east-1.aws.neon.tech/neondb";
    assert.equal(resolveLaunchTarget({ DIRECT_URL: "postgresql://u:p@127.0.0.1:5432/x" }, true, "/nonexistent").kind, "local");
    assert.equal(resolveLaunchTarget({ DIRECT_URL: prod, BACKFILL_ALLOWED_HOSTS: "other.example.test, ep-prod.us-east-1.aws.neon.tech" }, true, "/nonexistent").kind, "listed");
    assert.throws(() => resolveLaunchTarget({ DIRECT_URL: prod }, true, "/nonexistent"), /BACKFILL_ALLOWED_HOSTS/);
    assert.throws(() => resolveLaunchTarget({ DIRECT_URL: prod, BACKFILL_ALLOWED_HOSTS: "ep-prod.us-east-1.aws.neon.tech" }, false, "/nonexistent"), /neither the Neon dev endpoint nor a local Postgres/);
  });
});
