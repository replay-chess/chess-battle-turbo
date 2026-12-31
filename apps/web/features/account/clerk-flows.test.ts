// The Clerk JS flows of Settings › Account (phase-10 plan §5.2: email change and password) against a fake Clerk user:
// the call order, the reuse of a leftover address, the old address removed after the switch, every Clerk error code
// mapped to the plan's inline copy, and Clerk's step-up error passed through untouched for `useReverification`.
// No live Clerk account is changed by any test.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FlowError,
  confirmEmailChange,
  passwordProblem,
  resendEmailCode,
  savePassword,
  startEmailChange,
  type ClerkUserLike,
  type EmailAddressLike,
} from "./clerk-flows";
import { ACCOUNT_COPY as C } from "./copy";

const clerkError = (code: string) => Object.assign(new Error(code), { errors: [{ code }] });

function fakeUser(opts: { password?: boolean; fail?: Partial<Record<"create" | "prepare" | "attempt" | "update" | "password" | "destroy", string>> } = {}) {
  const calls: string[] = [];
  const fail = opts.fail ?? {};
  const address = (id: string, email: string): EmailAddressLike => ({
    id,
    emailAddress: email,
    async prepareVerification(p) {
      calls.push(`prepare:${id}:${p.strategy}`);
      if (fail.prepare) throw clerkError(fail.prepare);
    },
    async attemptVerification(p) {
      calls.push(`attempt:${id}:${p.code}`);
      if (fail.attempt) throw clerkError(fail.attempt);
      return { verification: { status: "verified" } };
    },
    async destroy() {
      calls.push(`destroy:${id}`);
      if (fail.destroy) throw clerkError(fail.destroy);
    },
  });
  const user: ClerkUserLike & { emailAddresses: EmailAddressLike[] } = {
    primaryEmailAddressId: "idn_old",
    emailAddresses: [address("idn_old", "rohit@example.com")],
    passwordEnabled: opts.password ?? true,
    async createEmailAddress({ email }) {
      calls.push(`create:${email}`);
      if (fail.create) throw clerkError(fail.create);
      const a = address("idn_new", email);
      user.emailAddresses.push(a);
      return a;
    },
    async update(p) {
      calls.push(`update:${p.primaryEmailAddressId}`);
      if (fail.update) throw clerkError(fail.update);
      user.primaryEmailAddressId = p.primaryEmailAddressId;
    },
    async updatePassword(p) {
      calls.push(`password:${p.currentPassword ?? "-"}:${p.newPassword}:${p.signOutOfOtherSessions}`);
      if (fail.password) throw clerkError(fail.password);
    },
  };
  return { user, calls };
}

async function rejectsWith(p: Promise<unknown>, message: string, field?: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof FlowError, String(err));
    assert.equal(err.message, message);
    if (field) assert.equal(err.field, field);
    return true;
  });
}

describe("email change", () => {
  it("create → send code → verify → make primary → remove the old address", async () => {
    const { user, calls } = fakeUser();
    const a = await startEmailChange(user, "  New@Example.com ");
    await resendEmailCode(a);
    assert.equal(await confirmEmailChange(user, a, "123 456"), "New@Example.com");
    assert.deepEqual(calls, [
      "create:New@Example.com",
      "prepare:idn_new:email_code",
      "prepare:idn_new:email_code",
      "attempt:idn_new:123456",
      "update:idn_new",
      "destroy:idn_old",
    ]);
    assert.equal(user.primaryEmailAddressId, "idn_new");
  });
  it("a leftover unverified address is reused, never created twice", async () => {
    const { user, calls } = fakeUser();
    await startEmailChange(user, "new@example.com");
    await startEmailChange(user, "NEW@example.com");
    assert.deepEqual(calls.filter((c) => c.startsWith("create")), ["create:new@example.com"]);
  });
  it("refuses a malformed address and the current one before Clerk is asked", async () => {
    const { user, calls } = fakeUser();
    await rejectsWith(startEmailChange(user, "not-an-email"), C.emailInvalid, "email");
    await rejectsWith(startEmailChange(user, "ROHIT@example.com"), C.emailSame, "email");
    assert.deepEqual(calls, []);
  });
  it("maps Clerk's codes: taken, bad code, anything else generic", async () => {
    await rejectsWith(startEmailChange(fakeUser({ fail: { create: "form_identifier_exists" } }).user, "a@b.co"), "That email is already used by another account.", "email");
    const bad = fakeUser({ fail: { attempt: "form_code_incorrect" } });
    const a = await startEmailChange(bad.user, "a@b.co");
    await rejectsWith(confirmEmailChange(bad.user, a, "000000"), "That code didn't work. Check it or resend.", "code");
    await rejectsWith(confirmEmailChange(bad.user, a, "12"), C.codeBad, "code");
    assert.equal(bad.calls.filter((c) => c.startsWith("update")).length, 0, "no switch after a bad code");
    await rejectsWith(startEmailChange(fakeUser({ fail: { prepare: "rate_limit_exceeded" } }).user, "a@b.co"), C.emailGeneric, "form");
  });
  it("a failed removal of the old address still completes the change", async () => {
    const { user } = fakeUser({ fail: { destroy: "resource_not_found" } });
    const a = await startEmailChange(user, "a@b.co");
    assert.equal(await confirmEmailChange(user, a, "123456"), "a@b.co");
  });
  it("Clerk's step-up error reaches useReverification untouched", async () => {
    const { user } = fakeUser({ fail: { create: "session_reverification_required" } });
    await assert.rejects(startEmailChange(user, "a@b.co"), (err: unknown) => !(err instanceof FlowError) && (err as Error).message === "session_reverification_required");
  });
});

describe("password", () => {
  it("own checks first: current needed only with a password, 8+ characters, the two must match", () => {
    assert.equal(passwordProblem({ current: "", next: "longenough", repeat: "longenough" }, true)?.field, "current");
    assert.equal(passwordProblem({ current: "", next: "longenough", repeat: "longenough" }, false), null);
    assert.equal(passwordProblem({ current: "x", next: "short", repeat: "short" }, true)?.message, C.pwdShort);
    assert.equal(passwordProblem({ current: "x", next: "longenough", repeat: "longenougx" }, true)?.message, C.pwdMismatch);
  });
  it("change signs out the other sessions; set (Google-only) sends no current password", async () => {
    const change = fakeUser({ password: true });
    await savePassword(change.user, { current: "old-pass", next: "new-pass-1", repeat: "new-pass-1" });
    assert.deepEqual(change.calls, ["password:old-pass:new-pass-1:true"]);
    const set = fakeUser({ password: false });
    await savePassword(set.user, { current: "", next: "new-pass-1", repeat: "new-pass-1" });
    assert.deepEqual(set.calls, ["password:-:new-pass-1:true"]);
  });
  it("maps Clerk's codes: wrong current, weak or pwned, generic", async () => {
    const input = { current: "old-pass", next: "new-pass-1", repeat: "new-pass-1" };
    await rejectsWith(savePassword(fakeUser({ fail: { password: "form_password_incorrect" } }).user, input), C.pwdWrong, "current");
    await rejectsWith(savePassword(fakeUser({ fail: { password: "form_password_pwned" } }).user, input), C.pwdWeak, "new");
    await rejectsWith(savePassword(fakeUser({ fail: { password: "internal_clerk_error" } }).user, input), C.pwdGeneric, "form");
  });
});
