import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALLOWED_STATUSES,
  codeForStatus,
  CONFLICT_REASONS,
  ERROR_CODES,
  FAIR_USE_SCOPES,
  ERROR_STATUS,
  FORBIDDEN_REASONS,
  GONE_REASONS,
  ILLEGAL_MOVES_REASONS,
  isErrorCode,
  RATE_LIMIT_REASONS,
  statusFor,
  SUBSCRIPTION_REASONS,
  VALIDATION_REASONS,
} from "./codes";

describe("codes", () => {
  it("maps every code to exactly one allowed status", () => {
    const allowed = new Set<number>(ALLOWED_STATUSES);
    for (const [code, status] of Object.entries(ERROR_STATUS)) {
      assert.equal(typeof status, "number", code);
      assert.ok(allowed.has(status), `${code} → ${status} is not an allowed status`);
    }
  });

  it("has unique codes in snake_case and lists them all in ERROR_CODES", () => {
    assert.equal(new Set(ERROR_CODES).size, ERROR_CODES.length);
    assert.deepEqual([...ERROR_CODES].sort(), Object.keys(ERROR_STATUS).sort());
    for (const code of ERROR_CODES) assert.match(code, /^[a-z]+(_[a-z]+)*$/);
  });

  it("keeps the reason registries free of duplicates", () => {
    for (const list of [
      SUBSCRIPTION_REASONS, CONFLICT_REASONS, FORBIDDEN_REASONS, VALIDATION_REASONS, ILLEGAL_MOVES_REASONS,
    ] as readonly (readonly string[])[]) {
      assert.equal(new Set(list).size, list.length);
    }
  });

  it("pins the P1 + P2 + P3 ledger (append-only: removing or remapping a code is a breaking change)", () => {
    assert.deepEqual(ERROR_STATUS, {
      invalid_json: 400, validation_failed: 400, unauthorized: 401,
      subscription_required: 402, payment_update_required: 402,
      forbidden: 403, not_found: 404, conflict: 409, already_subscribed: 409,
      payload_too_large: 413, rate_limited: 429, internal: 500, upstream_unavailable: 502,
      maintenance: 503, not_configured: 503, unavailable: 503,
      // P2
      in_flight: 409, idempotency_key_reused: 422, illegal_position: 422, illegal_moves: 422,
      // P3
      gone: 410,
      // P7
      fair_use_limit: 429,
      // P10
      reverification_required: 403,
      // P12
      precondition_failed: 412,
      // Native apps (docs/native R10)
      client_upgrade_required: 426,
    });
    // Ledger order is append-only too: P1's and P2's codes keep their positions.
    assert.deepEqual(ERROR_CODES.slice(16, 21), ["in_flight", "idempotency_key_reused", "illegal_position", "illegal_moves", "gone"]);
    assert.deepEqual([...SUBSCRIPTION_REASONS].slice(0, 4), ["trial_available", "trial_used", "expired", "payment_failed"]);
    assert.deepEqual([...FORBIDDEN_REASONS].slice(0, 1), ["cooldown"]);
  });

  it("has the P2 rows of phase-02 §0.2", () => {
    assert.equal(statusFor("in_flight"), 409);
    assert.equal(statusFor("idempotency_key_reused"), 422);
    assert.equal(statusFor("illegal_position"), 422);
    assert.equal(statusFor("illegal_moves"), 422);
    for (const reason of ["already_started", "already_completed", "not_bot_game", "not_finished", "rev_gap"]) {
      assert.ok((CONFLICT_REASONS as readonly string[]).includes(reason), reason);
    }
    assert.deepEqual([...CONFLICT_REASONS].slice(0, 5), ["already_started", "already_completed", "not_bot_game", "not_finished", "rev_gap"]);
    // mode_not_available is a validation_failed reason (400), claim_mismatch an illegal_moves reason (422): not codes.
    assert.deepEqual([...VALIDATION_REASONS].slice(0, 1), ["mode_not_available"]);
    assert.deepEqual([...ILLEGAL_MOVES_REASONS], ["claim_mismatch"]);
    assert.equal(isErrorCode("mode_not_available"), false);
    assert.equal(isErrorCode("claim_mismatch"), false);
  });

  it("has the P3 rows of phase-03 §7.1: gone → 410 and the five conflict reasons, appended after P2's", () => {
    assert.equal(statusFor("gone"), 410);
    assert.equal(isErrorCode("gone"), true);
    assert.equal(codeForStatus(410), "gone");
    // Append-only: P2's, P3's and P4's reasons keep their positions (P5 appends after them, see below).
    assert.deepEqual([...CONFLICT_REASONS].slice(0, 15), [
      "already_started", "already_completed", "not_bot_game", "not_finished", "rev_gap",
      "skipped", "already_running", "not_failed", "analysis_not_done", "already_ready",
      "linked_elsewhere", "already_linked", "sync_running", "plan_required", "profile_closed",
    ]);
    // PR1: a FEN that parses but is not a legal position is a 400 validation_failed reason (not the P2 422 code).
    assert.deepEqual([...VALIDATION_REASONS].slice(0, 2), ["mode_not_available", "illegal_position"]);
  });

  it("has the P4 rows of phase-04 §0.2 D4-05: the six conflict reasons (P3's not_failed reused), no new codes", () => {
    for (const reason of ["linked_elsewhere", "already_linked", "sync_running", "not_failed", "plan_required", "profile_closed"]) {
      assert.ok((CONFLICT_REASONS as readonly string[]).includes(reason), reason);
    }
    assert.equal(CONFLICT_REASONS.filter((r) => r === "not_failed").length, 1);
    // One status per code (consistency R-06): upstream_unavailable is always 502, rate_limited always 429.
    assert.equal(statusFor("upstream_unavailable"), 502);
    assert.equal(statusFor("rate_limited"), 429);
    assert.equal(ERROR_CODES.indexOf("gone"), 20, "P4 adds no error code");
  });

  it("has the P5 rows of phase-05 §0, §5.6, §7.2: session_ended, two validation reasons, the durable 429 reasons, no new code", () => {
    // Append-only: P9 appends after it (see below).
    assert.deepEqual([...CONFLICT_REASONS].slice(15, 16), ["session_ended"]);
    assert.deepEqual([...VALIDATION_REASONS].slice(2, 4), ["cursor_filter_mismatch", "new_per_day_above_cap"]);
    assert.deepEqual([...RATE_LIMIT_REASONS].slice(0, 3), ["daily_puzzle_limit", "session_limit", "report_limit"]);
    assert.equal(new Set(RATE_LIMIT_REASONS).size, RATE_LIMIT_REASONS.length);
    assert.equal(ERROR_CODES.indexOf("gone"), 20, "P5 adds no error code");
    assert.equal(isErrorCode("session_ended"), false, "a conflict reason, not a code");
  });

  it("has the P7 row of phase-07 §0 D4: fair_use_limit → 429 after P3's gone, its scopes, and no new conflict reason", () => {
    assert.equal(statusFor("fair_use_limit"), 429);
    assert.equal(isErrorCode("fair_use_limit"), true);
    assert.equal(ERROR_CODES.indexOf("fair_use_limit"), ERROR_CODES.indexOf("gone") + 1, "appended after P3's gone");
    // A bare 429 is still the burst limiter's rate_limited, never a fair-use cap.
    assert.equal(codeForStatus(429), "rate_limited");
    assert.deepEqual([...FAIR_USE_SCOPES], ["day", "month", "trial", "cost"]);
    // The plan's `analysis_not_ready` / `already_complete` are the existing P3 / P2 reasons (interface check §1).
    for (const reused of ["analysis_not_done", "already_completed"]) assert.ok((CONFLICT_REASONS as readonly string[]).includes(reused), reused);
    for (const notAdded of ["analysis_not_ready", "already_complete"]) assert.equal((CONFLICT_REASONS as readonly string[]).includes(notAdded), false, notAdded);
    assert.equal(new Set(FAIR_USE_SCOPES).size, FAIR_USE_SCOPES.length);
  });

  it("has the P8 rows of phase-08 §7.3: content_version_mismatch and drill_not_available, appended, no new code", () => {
    assert.deepEqual([...CONFLICT_REASONS].slice(16, 18), ["content_version_mismatch", "drill_not_available"]);
    assert.equal(new Set(CONFLICT_REASONS).size, CONFLICT_REASONS.length);
    assert.equal(ERROR_CODES.indexOf("fair_use_limit"), 21, "P8 adds no error code (21 before Phase 7, whose fair_use_limit is the 22nd)");
    assert.equal(isErrorCode("content_version_mismatch"), false, "a conflict reason, not a code");
    assert.equal(isErrorCode("bad_request"), false, "P8 uses no bad_request");
  });

  it("has the P9 rows of phase-09 §7.2 (R19): three conflict reasons, the gone reasons, two durable 429 reasons, no new code", () => {
    assert.deepEqual([...CONFLICT_REASONS].slice(18, 21), ["own_link", "live_game", "already_in_game"]);
    assert.deepEqual([...GONE_REASONS], ["expired", "cancelled", "declined", "creator_unavailable", "revoked"]);
    assert.deepEqual([...RATE_LIMIT_REASONS].slice(3, 5), ["challenge_daily_limit", "share_daily_limit"]);
    for (const list of [CONFLICT_REASONS, GONE_REASONS, RATE_LIMIT_REASONS] as readonly (readonly string[])[]) {
      assert.equal(new Set(list).size, list.length);
    }
    // P2's already_started is reused (CHL-3, CHL-5), not registered twice; gone is P3's code.
    assert.equal(CONFLICT_REASONS.filter((r) => r === "already_started").length, 1);
    assert.equal(statusFor("gone"), 410);
    assert.equal(ERROR_CODES.indexOf("fair_use_limit"), 21, "P9 adds no error code (the 22nd is Phase 7's fair_use_limit)");
    for (const reason of ["own_link", "live_game", "already_in_game", "creator_unavailable", "revoked"]) {
      assert.equal(isErrorCode(reason), false, `${reason} is a reason, not a code`);
    }
  });

  it("has the P10 rows of phase-10 §5.6: reverification_required → 403 appended, paused, the 16 conflict reasons", () => {
    assert.equal(statusFor("reverification_required"), 403);
    assert.equal(ERROR_CODES.indexOf("reverification_required"), 22, "P10 adds exactly one code, the 23rd");
    assert.equal(ERROR_CODES[22], "reverification_required");
    // A bare 403 stays `forbidden`; the step-up code is never inferred from a status.
    assert.equal(codeForStatus(403), "forbidden");
    assert.deepEqual([...SUBSCRIPTION_REASONS].slice(4), ["paused"]);
    assert.deepEqual([...CONFLICT_REASONS].slice(21, 37), [
      "username_taken", "in_game", "last_admin", "hosting_tournament", "already_paused", "paused_recently",
      "trial_active", "not_active", "same_plan", "already_cancelling", "nothing_to_resume", "ended",
      "no_scheduled_change", "subscription_disabled", "avatar_missing", "payment_declined",
    ]);
    // (Coach round 11, judge 13: CO-4's `not_retryable` is appended after P10's; P12's reasons follow it.)
    assert.deepEqual([...CONFLICT_REASONS].slice(37, 38), ["not_retryable"]);
    assert.deepEqual([...FORBIDDEN_REASONS].slice(1, 2), ["profile_private"]);
    assert.deepEqual([...VALIDATION_REASONS].slice(4, 8), ["reserved", "invalid", "self", "confirm_mismatch"]);
    assert.deepEqual([...RATE_LIMIT_REASONS].slice(5), ["export_daily_limit"]);
    for (const list of [CONFLICT_REASONS, FORBIDDEN_REASONS, VALIDATION_REASONS, RATE_LIMIT_REASONS, SUBSCRIPTION_REASONS] as readonly (readonly string[])[]) {
      assert.equal(new Set(list).size, list.length);
    }
    // The plan's banned upstream names stay banned: a refresh failure is `upstream_unavailable {kind:"refresh"}`.
    assert.equal(isErrorCode("payment_declined"), false, "a conflict reason (an answer from the provider), not a code");
  });

  it("has the P12 rows of phase-12 §7.1: precondition_failed → 412 appended, nine new conflict and four forbidden reasons", () => {
    assert.equal(statusFor("precondition_failed"), 412);
    assert.equal(ERROR_CODES.length, 25, "P12 adds exactly one code (the 25th is the native apps' client_upgrade_required)");
    assert.equal(ERROR_CODES[23], "precondition_failed");
    // 412 has exactly one code, so a bare 412 from a legacy handler maps to it; 403 and 409 stay generic.
    assert.equal(codeForStatus(412), "precondition_failed");
    assert.equal(codeForStatus(403), "forbidden");
    assert.equal(codeForStatus(409), "conflict");
    assert.ok((ALLOWED_STATUSES as readonly number[]).includes(412));
    assert.deepEqual([...CONFLICT_REASONS].slice(38, 47), [
      "tournament_full", "registration_closed", "already_joined", "not_enough_players", "already_ended",
      "fen_taken", "slug_taken", "name_taken", "already_resolved",
    ]);
    // The billing provider move appends two (append-only list).
    assert.deepEqual([...CONFLICT_REASONS].slice(47, 49), ["lifetime_member", "renewal_unconfirmed"]);
    assert.deepEqual([...FORBIDDEN_REASONS].slice(2, 6), ["invite_required", "not_host", "not_participant", "self"]);
    // Reused, not registered twice: P2's already_started / not_finished, P10's last_admin.
    for (const reused of ["already_started", "not_finished", "last_admin"]) {
      assert.equal(CONFLICT_REASONS.filter((r) => r === reused).length, 1, reused);
    }
    for (const list of [CONFLICT_REASONS, FORBIDDEN_REASONS] as readonly (readonly string[])[]) {
      assert.equal(new Set(list).size, list.length);
    }
    for (const reason of ["tournament_full", "invite_required", "not_host", "fen_taken"]) {
      assert.equal(isErrorCode(reason), false, `${reason} is a reason, not a code`);
    }
  });

  it("has the native store-purchase reasons, appended: four conflicts, three validation reasons, no new code", () => {
    const conflicts = ["purchase_in_use", "purchase_unbound", "purchase_stale", "managed_by_store"];
    const invalid = ["purchase_invalid", "purchase_product_unknown", "purchase_wrong_environment"];
    assert.deepEqual([...CONFLICT_REASONS].slice(49, 53), conflicts);
    assert.deepEqual([...VALIDATION_REASONS].slice(8, 11), invalid);
    for (const reason of [...conflicts, ...invalid]) assert.equal(isErrorCode(reason), false, reason);
  });

  it("has the native apps' rows (docs/native R10, R16): client_upgrade_required → 426 and ai_permission_required, appended", () => {
    assert.equal(statusFor("client_upgrade_required"), 426);
    assert.equal(ERROR_CODES[24], "client_upgrade_required");
    assert.equal(codeForStatus(426), "client_upgrade_required");
    assert.deepEqual([...FORBIDDEN_REASONS].slice(6), ["ai_permission_required"]);
    assert.equal(isErrorCode("ai_permission_required"), false, "a reason, not a code");
  });

  it("never infers a P2 code from a bare status", () => {
    assert.equal(codeForStatus(409), "conflict");
    assert.equal(codeForStatus(422), "internal");
  });

  it("never contains the codes the plan bans", () => {
    for (const banned of [
      "membership_ended", "origin_mismatch", "upstream_timeout", "upstream_error", "refresh_failed",
      "upstream_rate_limited", "unauthenticated", "bad_request", "unsupported_media_type",
    ]) {
      assert.equal(isErrorCode(banned), false, banned);
    }
  });

  it("helpers", () => {
    assert.equal(statusFor("rate_limited"), 429);
    assert.equal(isErrorCode("not_found"), true);
    assert.equal(isErrorCode("toString"), false);
    assert.equal(isErrorCode(404), false);
    assert.equal(codeForStatus(401), "unauthorized");
    assert.equal(codeForStatus(404), "not_found");
    assert.equal(codeForStatus(400), "invalid_json");
    assert.equal(codeForStatus(418), "internal");
  });
});
