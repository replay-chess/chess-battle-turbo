// Plan §12.1 lib/auth/clerk-errors.test.ts: every row of §8.4 maps to the right state/field/copy; Retry-After parsing
// (seconds and HTTP date), default 30, lockout seconds; unknown codes → the generic banner; no identifier ever appears
// in a message.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AUTH_COPY,
  CLERK_UNAVAILABLE,
  DEFAULT_RETRY_AFTER_SEC,
  formatCountdown,
  mapClerkError,
  parseRetryAfter,
  rateLimitedMessage,
  readClerkError,
  type AuthScreen,
} from "./clerk-errors";

/** A Clerk API response error as clerk-js throws it (ClerkAPIResponseError: errors[], status, retryAfter). */
function clerkErr(code: string, opts: { status?: number; retryAfter?: number; meta?: Record<string, unknown>; message?: string } = {}) {
  return Object.assign(new Error(opts.message ?? `${code} for knightowl88@gmail.com`), {
    clerkError: true,
    status: opts.status ?? 422,
    retryAfter: opts.retryAfter,
    errors: [{ code, message: `Clerk says knightowl88@gmail.com ${code}`, longMessage: "x", meta: opts.meta ?? {} }],
  });
}

const EMAIL = "knightowl88@gmail.com";

describe("mapClerkError (plan §8.4)", () => {
  it("sign-in rows", () => {
    assert.deepEqual(mapClerkError(clerkErr("form_password_incorrect"), "sign-in"), {
      state: "wrong_password",
      field: "password",
      message: AUTH_COPY.wrongPassword,
      code: "form_password_incorrect",
    });
    const unknown = mapClerkError(clerkErr("form_identifier_not_found", { status: 404 }), "sign-in");
    assert.equal(unknown.state, "unknown_email");
    assert.equal(unknown.field, "email");
    assert.equal(unknown.message, "No account uses this email.");
    assert.deepEqual(unknown.link, { to: "sign-up", label: "Sign up instead", suffix: "?" });
    const google = mapClerkError(clerkErr("strategy_for_user_invalid"), "sign-in");
    assert.equal(google.state, "default");
    assert.equal(google.field, "password");
    assert.equal(google.message, "This account uses Google. Continue with Google.");
    assert.equal(google.oauthOnly, true);
  });

  it("reset rows", () => {
    const unknown = mapClerkError(clerkErr("form_identifier_not_found"), "reset");
    assert.equal(unknown.state, "unknown_email");
    assert.deepEqual(unknown.link, { to: "sign-up", label: "Create one", suffix: "?" });
    const google = mapClerkError(clerkErr("strategy_for_user_invalid"), "reset");
    assert.equal(google.field, "email");
    assert.equal(google.message, "This account signs in with Google. No password to reset.");
    // Clerk Core 3: the reset sign-in exists, its sendCode finds no reset factor (a ClerkRuntimeError: `code`, no errors[]).
    const noFactor = mapClerkError({ code: "factor_not_found", message: "Reset password email code factor not found" }, "reset");
    assert.equal(noFactor.message, "This account signs in with Google. No password to reset.");
    assert.equal(noFactor.oauthOnly, true);
    assert.notEqual(mapClerkError({ code: "factor_not_found" }, "sign-in").oauthOnly, true, "reset screen only");
    assert.equal(mapClerkError(clerkErr("form_code_incorrect"), "reset").state, "wrong_code");
    assert.equal(mapClerkError(clerkErr("verification_expired"), "reset").state, "expired");
    assert.equal(mapClerkError(clerkErr("form_password_pwned"), "reset").state, "weak_password");
  });

  it("sign-up rows", () => {
    const taken = mapClerkError(clerkErr("form_identifier_exists"), "sign-up");
    assert.equal(taken.state, "email_taken");
    assert.equal(taken.field, "email");
    assert.equal(taken.message, "An account already uses this email.");
    assert.deepEqual(taken.link, { to: "sign-in", label: "Sign in instead", suffix: "." });
    for (const code of ["form_password_pwned", "form_password_length_too_short", "form_password_validation_failed", "form_password_size_in_bytes_exceeded"]) {
      assert.deepEqual(mapClerkError(clerkErr(code), "sign-up"), { state: "weak_password", field: "password", message: AUTH_COPY.weakPassword, code });
    }
    assert.deepEqual(mapClerkError(clerkErr("form_param_nil", { meta: { param_name: "email_address" } }), "sign-up"), {
      state: "empty_fields",
      field: "email",
      message: "Enter your email address.",
      code: "form_param_nil",
    });
    assert.equal(mapClerkError(clerkErr("form_param_nil", { meta: { param_name: "password" } }), "sign-up").message, "Choose a password.");
    for (const code of ["captcha_invalid", "captcha_missing_token"]) {
      assert.deepEqual(mapClerkError(clerkErr(code), "sign-up"), { state: "default", banner: "service", message: AUTH_COPY.captcha, code });
    }
  });

  it("verify rows", () => {
    assert.deepEqual(mapClerkError(clerkErr("form_code_incorrect"), "verify"), {
      state: "wrong_code",
      field: "code",
      message: "That code doesn't match. Check the latest email and try again.",
      code: "form_code_incorrect",
    });
    assert.deepEqual(mapClerkError(clerkErr("verification_expired"), "verify"), {
      state: "expired",
      field: "code",
      message: "This code has expired. Send a new one below.",
      code: "verification_expired",
    });
    const tooMany = mapClerkError(clerkErr("verification_failed"), "verify");
    assert.equal(tooMany.state, "rate_limited");
    assert.equal(tooMany.message, "Too many attempts. Send a new code and try again.");
  });

  it("429 on any screen: Retry-After seconds, default 30", () => {
    for (const screen of ["sign-in", "sign-up", "verify", "reset"] as AuthScreen[]) {
      const m = mapClerkError(clerkErr("too_many_requests", { status: 429, retryAfter: 5 }), screen);
      assert.equal(m.state, "rate_limited");
      assert.equal(m.banner, "rate_limited");
      assert.equal(m.retryAfterSec, 5);
      assert.equal(m.message, "Too many attempts. Try again in 0:05, or reset your password.");
    }
    const noHint = mapClerkError(Object.assign(new Error("x"), { status: 429, errors: [] }), "sign-in");
    assert.equal(noHint.retryAfterSec, DEFAULT_RETRY_AFTER_SEC);
    assert.equal(noHint.code, "too_many_requests");
  });

  it("user_locked: lockout seconds, capped at 59:59", () => {
    const m = mapClerkError(clerkErr("user_locked", { status: 403, meta: { lockout_expires_in_seconds: 1800 } }), "sign-in");
    assert.equal(m.state, "rate_limited");
    assert.equal(m.retryAfterSec, 1800);
    assert.equal(m.message, "Too many attempts. Try again in 30:00, or reset your password.");
    const long = mapClerkError(clerkErr("user_locked", { meta: { lockout_expires_in_seconds: 86_400 } }), "sign-in");
    assert.equal(long.retryAfterSec, 3599);
    assert.match(long.message, /59:59/);
    assert.equal(mapClerkError(clerkErr("user_locked"), "sign-in").retryAfterSec, 30);
  });

  it("session_exists navigates with no message", () => {
    for (const code of ["session_exists", "identifier_already_signed_in"]) {
      assert.deepEqual(mapClerkError(clerkErr(code), "sign-in"), { state: "default", message: "", navigate: true, code });
    }
  });

  it("network errors and clerk-js not loading → the service banner", () => {
    for (const err of [new TypeError("Failed to fetch"), Object.assign(new Error("ClerkJS: Network error"), { code: "network_error" }), { code: CLERK_UNAVAILABLE }]) {
      const m = mapClerkError(err, "sign-in");
      assert.equal(m.banner, "service");
      assert.equal(m.message, "Couldn't reach the sign-in service. Check your connection or ad blocker and try again.");
    }
    assert.equal(mapClerkError({ code: CLERK_UNAVAILABLE }, "sign-up").code, CLERK_UNAVAILABLE);
  });

  it("unknown codes and odd values → generic banner with a safe code", () => {
    assert.deepEqual(mapClerkError(clerkErr("something_new"), "sign-in"), {
      state: "default",
      banner: "service",
      message: "Something went wrong. Try again.",
      code: "something_new",
    });
    assert.equal(mapClerkError(new Error("boom"), "reset").code, "unknown");
    assert.equal(mapClerkError(null, "verify").code, "unknown");
    assert.equal(mapClerkError(clerkErr("Bad Code With Spaces"), "verify").code, "unknown");
    // A code that belongs to another screen is not mapped there.
    assert.equal(mapClerkError(clerkErr("form_identifier_exists"), "sign-in").banner, "service");
  });

  it("enumeration protection (Q9) folds unknown_email into one generic message", () => {
    const a = mapClerkError(clerkErr("form_identifier_not_found"), "sign-in", { enumerationProtection: true });
    const b = mapClerkError(clerkErr("form_password_incorrect"), "sign-in", { enumerationProtection: true });
    assert.equal(a.message, "Check your email and password.");
    assert.equal(a.message, b.message);
    assert.notEqual(a.state, "unknown_email");
  });

  it("no message ever contains the identifier or Clerk's own text", () => {
    const codes = [
      "form_password_incorrect",
      "form_identifier_not_found",
      "strategy_for_user_invalid",
      "form_identifier_exists",
      "form_password_pwned",
      "form_param_nil",
      "form_code_incorrect",
      "verification_expired",
      "verification_failed",
      "too_many_requests",
      "user_locked",
      "captcha_invalid",
      "something_new",
    ];
    for (const screen of ["sign-in", "sign-up", "verify", "reset"] as AuthScreen[]) {
      for (const code of codes) {
        const m = mapClerkError(clerkErr(code, { status: code === "too_many_requests" ? 429 : 422 }), screen);
        assert.ok(!m.message.includes(EMAIL), `${screen}/${code}`);
        assert.ok(!m.message.includes("Clerk says"), `${screen}/${code}`);
      }
    }
  });
});

describe("Retry-After and countdown helpers", () => {
  it("parses seconds, numbers and HTTP dates", () => {
    const now = Date.parse("2026-11-19T12:00:00Z");
    assert.equal(parseRetryAfter("5", now), 5);
    assert.equal(parseRetryAfter(12, now), 12);
    assert.equal(parseRetryAfter("Thu, 19 Nov 2026 12:01:30 GMT", now), 90);
    assert.equal(parseRetryAfter("Thu, 19 Nov 2026 11:00:00 GMT", now), 0);
    assert.equal(parseRetryAfter("soon", now), null);
    assert.equal(parseRetryAfter("", now), null);
    assert.equal(parseRetryAfter(-1, now), null);
    assert.equal(parseRetryAfter(null, now), null);
  });

  it("an HTTP-date retryAfter on the error is honoured", () => {
    const now = Date.parse("2026-11-19T12:00:00Z");
    const err = Object.assign(new Error("x"), { status: 429, retryAfter: "Thu, 19 Nov 2026 12:00:45 GMT", errors: [{ code: "too_many_requests" }] });
    assert.equal(mapClerkError(err, "sign-in", { nowMs: now }).retryAfterSec, 45);
  });

  it("formats m:ss", () => {
    assert.equal(formatCountdown(30), "0:30");
    assert.equal(formatCountdown(65), "1:05");
    assert.equal(formatCountdown(0), "0:00");
    assert.equal(formatCountdown(-3), "0:00");
    assert.equal(formatCountdown(10_000), "59:59");
    assert.equal(rateLimitedMessage(30), "Too many attempts. Try again in 0:30, or reset your password.");
  });

  it("readClerkError reads the first code", () => {
    assert.deepEqual(readClerkError(clerkErr("form_code_incorrect")).code, "form_code_incorrect");
    assert.equal(readClerkError("nope").code, null);
  });
});
