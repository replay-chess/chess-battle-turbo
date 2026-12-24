import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DELETED_PLAYER_NAME as CT_DELETED_PLAYER_NAME, PURGE_STEPS as CT_PURGE_STEPS } from "@repo/contracts/http/account";
import { PURGE_STEP_MAX_ATTEMPTS, WEB_PURGE_STEPS } from "@repo/contracts/internal/account";
import {
  applyStepResult,
  confirmationMatches,
  DELETED_PLAYER_NAME,
  DELETION_TRANSACTION,
  deletionBlockers,
  initialPurgeSteps,
  isPurgeComplete,
  maskEmail,
  nextPurgeStep,
  normalisePurgeSteps,
  PURGE_MAX_ATTEMPTS,
  PURGE_STEPS,
  purgeJobDedupeKey,
  r2Prefixes,
  type PurgeSteps,
} from "./deletion-plan";

const now = new Date("2026-12-02T10:00:00Z");

describe("pre-flight blockers (§8.12 step 1)", () => {
  const ok = { liveGames: 0, role: "USER", adminCount: 1, hostedOpenTournaments: 0 };
  it("none for an ordinary member", () => assert.deepEqual(deletionBlockers(ok), []));
  it("a live game, the last admin, a hosted lobby tournament: in that order", () => {
    assert.deepEqual(deletionBlockers({ ...ok, liveGames: 1 }), ["in_game"]);
    assert.deepEqual(deletionBlockers({ ...ok, role: "ADMIN", adminCount: 1 }), ["last_admin"]);
    assert.deepEqual(deletionBlockers({ ...ok, role: "ADMIN", adminCount: 2 }), []);
    assert.deepEqual(deletionBlockers({ ...ok, hostedOpenTournaments: 1 }), ["hosting_tournament"]);
    assert.deepEqual(deletionBlockers({ liveGames: 2, role: "ADMIN", adminCount: 1, hostedOpenTournaments: 3 }), ["in_game", "last_admin", "hosting_tournament"]);
  });
});

describe("confirmation and masking", () => {
  it("a user deletion needs the exact username, case included; Clerk and admin deletions need none", () => {
    assert.equal(confirmationMatches("user", "knightowl_88", "knightowl_88"), true);
    assert.equal(confirmationMatches("user", "KnightOwl_88", "knightowl_88"), false);
    assert.equal(confirmationMatches("user", " knightowl_88", "knightowl_88"), false);
    assert.equal(confirmationMatches("user", undefined, "knightowl_88"), false);
    assert.equal(confirmationMatches("user", "x", null), false);
    assert.equal(confirmationMatches("clerk", undefined, "knightowl_88"), true);
    assert.equal(confirmationMatches("admin", null, null), true);
  });

  it("emails are masked to the first character and the domain (\"r••••@gmail.com\")", () => {
    assert.equal(maskEmail("rohit.p@gmail.com"), "r••••@gmail.com");
    assert.equal(maskEmail("é@example.org"), "é••••@example.org");
    assert.equal(maskEmail("not-an-email"), "••••");
    assert.equal(maskEmail(null), "");
    assert.equal(maskEmail("a@b"), "a••••@b");
  });
});

describe("initial purge steps by source (§8.12 2b)", () => {
  const facts = { source: "user" as const, subscriptionId: "sub_1", subscriptionStatus: "active", hasBillingCustomer: true, hasLichessToken: false, hasEmail: true };

  it("a member with a live subscription: cancel, the billing customer's delete and Clerk delete pending, no token to revoke", () => {
    const s = initialPurgeSteps(facts);
    assert.deepEqual(
      PURGE_STEPS.map((k) => [k, s[k].status]),
      [
        ["billing_cancel", "pending"],
        ["billing_customer_delete", "pending"],
        ["clerk_delete", "pending"],
        ["lichess_revoke", "skipped"],
        ["r2_delete", "pending"],
        ["posthog_delete", "pending"],
        ["confirmation_email", "pending"],
      ],
    );
    for (const k of PURGE_STEPS) assert.deepEqual([s[k].attempts, s[k].lastError, s[k].doneAt], [0, null, null]);
  });

  it("a Clerk-initiated deletion skips clerk_delete; no or a terminal subscription skips billing_cancel", () => {
    assert.equal(initialPurgeSteps({ ...facts, source: "clerk" }).clerk_delete.status, "skipped");
    assert.equal(initialPurgeSteps({ ...facts, subscriptionId: null, subscriptionStatus: null }).billing_cancel.status, "skipped");
    for (const status of ["cancelled", "expired", "failed"]) {
      assert.equal(initialPurgeSteps({ ...facts, subscriptionStatus: status }).billing_cancel.status, "skipped", status);
    }
    assert.equal(initialPurgeSteps({ ...facts, subscriptionStatus: "on_hold" }).billing_cancel.status, "pending");
    assert.equal(initialPurgeSteps({ ...facts, hasLichessToken: true }).lichess_revoke.status, "pending");
    const store = initialPurgeSteps({ ...facts, subscriptionId: "app_store:200", storeManaged: true });
    assert.deepEqual([store.billing_cancel.status, store.billing_customer_delete.status], ["skipped", "pending"], "only the buyer can cancel a store subscription; the web customer is still deleted");
    assert.equal(initialPurgeSteps({ ...facts, hasEmail: false }).confirmation_email.status, "skipped");
  });

  it("security review M5: the billing customer is deleted whenever the row holds one (a lifetime buyer too: nothing to cancel, the email still freed)", () => {
    const lifetime = initialPurgeSteps({ ...facts, subscriptionId: null, subscriptionStatus: "active" });
    assert.deepEqual([lifetime.billing_cancel.status, lifetime.billing_customer_delete.status], ["skipped", "pending"]);
    assert.equal(initialPurgeSteps({ ...facts, hasBillingCustomer: false }).billing_customer_delete.status, "skipped");
    // A deletion opened before this step existed: pending, run against the stored customer id (NULL → skipped).
    assert.equal(normalisePurgeSteps({ billing_cancel: { status: "done", attempts: 1, lastError: null, doneAt: now.toISOString() } }).billing_customer_delete.status, "pending");
  });

  it("security review H1: a retired provider's subscription is its own settled-but-open status: read back, never retried, never complete", () => {
    const retired = { status: "retired_provider" as const, attempts: 1, lastError: "retired_provider", doneAt: null };
    const steps = normalisePurgeSteps({ ...initialPurgeSteps(facts), billing_cancel: retired });
    assert.deepEqual(steps.billing_cancel, retired);
    assert.notEqual(nextPurgeStep(steps), "billing_cancel", "never picked up again");
    const rest = Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, k === "billing_cancel" ? v : { ...v, status: "done" }])) as PurgeSteps;
    assert.equal(isPurgeComplete(rest), false, "the owner must cancel it at the old provider");
  });

  it("the web-run steps and the attempt limit agree with the internal contract (INT-P1)", () => {
    for (const s of WEB_PURGE_STEPS) assert.ok((PURGE_STEPS as readonly string[]).includes(s), s);
    assert.equal(PURGE_MAX_ATTEMPTS, PURGE_STEP_MAX_ATTEMPTS);
    // The domain keeps its own zod-free copies; they must stay identical to the HTTP contract's (ME-15, SYS rows).
    assert.deepEqual([...PURGE_STEPS], [...CT_PURGE_STEPS]);
    assert.equal(DELETED_PLAYER_NAME, CT_DELETED_PLAYER_NAME);
  });

  it("R2 prefixes and the purge job key", () => {
    assert.deepEqual(r2Prefixes("u_ref1"), ["avatars/u_ref1/", "exports/u_ref1/"]);
    assert.equal(purgeJobDedupeKey("del_123"), "purge:del_123");
  });
});

describe("step machine", () => {
  it("success marks done (or skipped) with the time", () => {
    const pending = { status: "pending" as const, attempts: 0, lastError: null, doneAt: null };
    assert.deepEqual(applyStepResult(pending, { ok: true }, now), {
      state: { status: "done", attempts: 1, lastError: null, doneAt: now.toISOString() },
      retryAt: null,
      fatal: false,
    });
    assert.equal(applyStepResult(pending, { ok: true, skipped: true }, now).state.status, "skipped");
  });

  it("a failure stays pending with a future-dated retry; the tenth is fatal", () => {
    let state = { status: "pending" as const, attempts: 0, lastError: null as string | null, doneAt: null };
    const retries: number[] = [];
    for (let i = 1; i < PURGE_MAX_ATTEMPTS; i++) {
      const t = applyStepResult(state, { ok: false, error: "timeout" }, now);
      assert.equal(t.state.status, "pending");
      assert.equal(t.fatal, false);
      retries.push((t.retryAt!.getTime() - now.getTime()) / 1000);
      state = t.state as typeof state;
    }
    assert.deepEqual(retries, [60, 300, 1800, 7200, 21600, 21600, 21600, 21600, 21600]);
    const last = applyStepResult(state, { ok: false, error: "x".repeat(900) }, now);
    assert.deepEqual([last.state.status, last.state.attempts, last.fatal, last.retryAt, last.state.lastError!.length], ["failed", 10, true, null, 500]);
  });

  it("runs the steps in order and completes when every one is done or skipped", () => {
    let steps: PurgeSteps = initialPurgeSteps({ source: "clerk", subscriptionId: "sub_1", subscriptionStatus: "active", hasBillingCustomer: true, hasLichessToken: false, hasEmail: true });
    const order: string[] = [];
    for (let step = nextPurgeStep(steps); step; step = nextPurgeStep(steps)) {
      order.push(step);
      steps = { ...steps, [step]: applyStepResult(steps[step], { ok: true }, now).state };
    }
    assert.deepEqual(order, ["billing_cancel", "billing_customer_delete", "r2_delete", "posthog_delete", "confirmation_email"]);
    assert.equal(isPurgeComplete(steps), true);
    assert.equal(isPurgeComplete({ ...steps, r2_delete: { status: "failed", attempts: 10, lastError: "x", doneAt: null } }), false);
  });
});

describe("transaction plan (§8.12 step 2)", () => {
  const ids = DELETION_TRANSACTION.map((s) => s.id);

  it("starts with the statement timeout and runs the phases a → g in order", () => {
    assert.equal(DELETION_TRANSACTION[0]!.sql, "SET LOCAL statement_timeout = '25s'");
    const phases = DELETION_TRANSACTION.map((s) => s.phase);
    assert.deepEqual([...phases].sort(), phases);
    assert.equal(new Set(ids).size, ids.length);
  });

  it("anonymises shared rows before deleting the user, and the user before the purge job", () => {
    const pos = (id: string) => ids.indexOf(id);
    for (const id of ["games_white_name", "games_black_name", "game_players_opponent_name", "finished_participants_name", "reports_unlink_resolved", "reports_delete_open", "consent_records_unlink", "games_only_theirs", "shares", "store_purchases_release"]) {
      assert.ok(pos(id) >= 0 && pos(id) < pos("user"), id);
    }
    assert.ok(pos("account_deletions") < pos("user"));
    assert.ok(pos("user") < pos("purge_job") && pos("purge_job") < pos("audit_log"));
  });

  it("P12: the kept tournament rows are anonymised after the open participations are deleted (verify-1 correctness 2)", () => {
    const pos = (id: string) => ids.indexOf(id);
    for (const id of ["finished_participants_name", "final_standings_rows"]) {
      assert.ok(pos(id) > pos("open_participations_count") && pos(id) > pos("open_participations"), id);
    }
    assert.ok(pos("open_participations_count") < pos("open_participations"), "the counter UPDATE locks each arena first");
  });

  it("every fixed statement is keyed by $1 = users.id and names the deleted player", () => {
    for (const s of DELETION_TRANSACTION) {
      if (!s.sql || s.id === "statement_timeout") continue;
      assert.match(s.sql, /\$1/, s.id);
    }
    assert.equal(DELETED_PLAYER_NAME, "Deleted player");
    assert.match(DELETION_TRANSACTION.find((s) => s.id === "games_white_name")!.sql!, /"whiteName" = 'Deleted player', "whiteRating" = NULL/);
    assert.match(DELETION_TRANSACTION.find((s) => s.id === "queued_jobs")!.sql!, /kind <> 'ACCOUNT_PURGE'/);
  });

  it("P11's consent line unlinks the proof log instead of deleting it", () => {
    const consent = DELETION_TRANSACTION.find((s) => s.id === "consent_records_unlink")!;
    assert.equal(consent.sql, `UPDATE consent_records SET "userId" = NULL WHERE "userId" = $1`);
    assert.equal(consent.optionalTable, "consent_records");
  });
});
