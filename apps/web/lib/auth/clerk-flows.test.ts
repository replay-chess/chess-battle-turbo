// lib/auth/clerk-flows.ts on Clerk Core 3's step-method resources (SignInFuture / SignUpFuture), with fakes: each step
// resolves to `{ error }` and moves the fake's status the way FAPI would; the flows must call the same Clerk steps as
// the Core 2 flows did (a new sign-in / sign-up per submit, the email code sent for Client Trust, the reset code after
// the reset sign-in, finalize instead of setActive), and map a step's `{ error }` exactly as Core 2's thrown error.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  changeSignUpEmail,
  hasPendingEmailVerification,
  resetWithCode,
  resendEmailCode,
  sendResetCode,
  signInWithOAuth,
  signInWithPassword,
  signUpWithOAuth,
  signUpWithPassword,
  verifyEmailCode,
  type OAuthClerk,
  type SignInResource,
  type SignUpResource,
} from "./clerk-flows";

type Calls = string[];
const ok = { error: null };
const apiError = (code: string, extra: Record<string, unknown> = {}) => ({
  error: Object.assign(new Error(code), { errors: [{ code, meta: {} }], status: 422, ...extra }),
});

/** A SignInFuture fake: `answers` maps a step name to what it resolves to and the status it leaves. */
function fakeSignIn(answers: Record<string, { status?: string; error?: unknown; sessionId?: string }> = {}) {
  const calls: Calls = [];
  const state = {
    id: undefined as string | undefined,
    status: "needs_identifier",
    createdSessionId: null as string | null,
    supportedSecondFactors: [] as Array<{ strategy: string; emailAddressId?: string }>,
  };
  const run = (name: string, args?: unknown) => {
    calls.push(args === undefined ? name : `${name} ${JSON.stringify(args)}`);
    const a = answers[name] ?? {};
    if (a.error) return Promise.resolve({ error: a.error });
    state.id = "sia_1";
    if (a.status) state.status = a.status;
    if (a.sessionId) state.createdSessionId = a.sessionId;
    return Promise.resolve(ok);
  };
  const signIn = {
    get id() {
      return state.id;
    },
    get status() {
      return state.status;
    },
    get createdSessionId() {
      return state.createdSessionId;
    },
    get supportedSecondFactors() {
      return state.supportedSecondFactors;
    },
    password: (p: unknown) => run("password", p),
    create: (p: unknown) => run("create", p),
    finalize: () => run("finalize"),
    mfa: { sendEmailCode: () => run("mfa.sendEmailCode") },
    resetPasswordEmailCode: {
      sendCode: () => run("reset.sendCode"),
      verifyCode: (p: unknown) => run("reset.verifyCode", p),
      submitPassword: (p: unknown) => run("reset.submitPassword", p),
    },
  };
  return { signIn: signIn as unknown as SignInResource, calls, state };
}

function fakeSignUp(answers: Record<string, { status?: string; error?: unknown; sessionId?: string }> = {}) {
  const calls: Calls = [];
  const state = { id: undefined as string | undefined, status: "missing_requirements", createdSessionId: null as string | null, unverifiedFields: [] as string[] };
  const run = (name: string, args?: unknown) => {
    calls.push(args === undefined ? name : `${name} ${JSON.stringify(args)}`);
    const a = answers[name] ?? {};
    if (a.error) return Promise.resolve({ error: a.error });
    state.id = "sua_1";
    if (name === "create" || name === "update") state.unverifiedFields = ["email_address"];
    if (a.status) state.status = a.status;
    if (a.sessionId) state.createdSessionId = a.sessionId;
    return Promise.resolve(ok);
  };
  const signUp = {
    get id() {
      return state.id;
    },
    get status() {
      return state.status;
    },
    get createdSessionId() {
      return state.createdSessionId;
    },
    get unverifiedFields() {
      return state.unverifiedFields;
    },
    create: (p: unknown) => run("create", p),
    update: (p: unknown) => run("update", p),
    password: (p: unknown) => run("password", p),
    finalize: () => run("finalize"),
    verifications: {
      sendEmailCode: () => run("sendEmailCode"),
      verifyEmailCode: (p: unknown) => run("verifyEmailCode", p),
    },
  };
  return { signUp: signUp as unknown as SignUpResource, calls, state };
}

describe("signInWithPassword (Core 3 steps)", () => {
  it("a new sign-in with identifier and password, then finalize on complete", async () => {
    const f = fakeSignIn({ password: { status: "complete", sessionId: "sess_1" } });
    assert.deepEqual(await signInWithPassword(f.signIn, { identifier: "a@b.c", password: "pw" }), { kind: "complete" });
    assert.deepEqual(f.calls, ['password {"identifier":"a@b.c","password":"pw"}', "finalize"]);
  });

  it("Client Trust (or a second factor): sends the email code, then hands over to /sign-in/factor-two", async () => {
    for (const status of ["needs_client_trust", "needs_second_factor"]) {
      const f = fakeSignIn({ password: { status } });
      f.state.supportedSecondFactors = [{ strategy: "totp" }, { strategy: "email_code", emailAddressId: "idn_1" }];
      assert.deepEqual(await signInWithPassword(f.signIn, { identifier: "a@b.c", password: "pw" }), { kind: "continue", step: "factor-two" });
      assert.deepEqual(f.calls.slice(1), ["mfa.sendEmailCode"], status);
    }
    const noEmail = fakeSignIn({ password: { status: "needs_second_factor" } });
    noEmail.state.supportedSecondFactors = [{ strategy: "totp" }];
    assert.deepEqual(await signInWithPassword(noEmail.signIn, { identifier: "a@b.c", password: "pw" }), { kind: "continue", step: "factor-two" });
    assert.deepEqual(noEmail.calls.slice(1), [], "no email factor: nothing sent");
  });

  it("any other status → the prebuilt first-factor step; complete without a session is not finalized", async () => {
    const f = fakeSignIn({ password: { status: "needs_first_factor" } });
    assert.deepEqual(await signInWithPassword(f.signIn, { identifier: "a@b.c", password: "pw" }), { kind: "continue", step: "factor-one" });
    const g = fakeSignIn({ password: { status: "complete" } });
    assert.deepEqual(await signInWithPassword(g.signIn, { identifier: "a@b.c", password: "pw" }), { kind: "continue", step: "factor-one" });
    assert.ok(!g.calls.includes("finalize"));
  });

  it("a step's { error } is mapped as Core 2's thrown error; session_exists navigates", async () => {
    const wrong = await signInWithPassword(fakeSignIn({ password: apiError("form_password_incorrect") }).signIn, { identifier: "a", password: "b" });
    assert.equal(wrong.kind, "error");
    assert.equal(wrong.kind === "error" && wrong.error.state, "wrong_password");
    const limited = await signInWithPassword(
      fakeSignIn({ password: apiError("too_many_requests", { status: 429, retryAfter: 12 }) }).signIn,
      { identifier: "a", password: "b" },
    );
    assert.equal(limited.kind === "error" && limited.error.retryAfterSec, 12);
    assert.deepEqual(await signInWithPassword(fakeSignIn({ password: apiError("session_exists") }).signIn, { identifier: "a", password: "b" }), {
      kind: "complete",
    });
    const finalizeFails = fakeSignIn({ password: { status: "complete", sessionId: "s" }, finalize: apiError("session_exists") });
    assert.deepEqual(await signInWithPassword(finalizeFails.signIn, { identifier: "a", password: "b" }), { kind: "complete" });
  });
});

describe("OAuth start (the classic resource's authenticateWithRedirect, as Core 2)", () => {
  const clerkWith = (log: unknown[], fail?: unknown) =>
    ({
      client: {
        signIn: {
          authenticateWithRedirect: async (p: unknown) => {
            log.push(["signIn", p]);
            if (fail) throw fail;
          },
        },
        signUp: {
          authenticateWithRedirect: async (p: unknown) => {
            log.push(["signUp", p]);
            if (fail) throw fail;
          },
        },
      },
    }) as unknown as OAuthClerk;

  it("passes the callback with the return path and the completion target", async () => {
    const log: unknown[] = [];
    assert.equal(await signInWithOAuth(clerkWith(log), { strategy: "oauth_google", returnPath: "/play?x=1", complete: "/play?x=1" }), null);
    const md = { signupSource: "pricing", planIntent: "yearly" as const, v: 1 as const };
    assert.equal(await signUpWithOAuth(clerkWith(log), { strategy: "oauth_apple", returnPath: null, complete: "/onboarding", unsafeMetadata: md }), null);
    assert.deepEqual(log, [
      ["signIn", { strategy: "oauth_google", redirectUrl: "/sso-callback?redirect_url=%2Fplay%3Fx%3D1", redirectUrlComplete: "/play?x=1" }],
      ["signUp", { strategy: "oauth_apple", redirectUrl: "/sso-callback", redirectUrlComplete: "/onboarding", unsafeMetadata: md }],
    ]);
  });

  it("no client yet → clerk_unavailable; a thrown error is mapped", async () => {
    const none = await signInWithOAuth({ client: undefined } as unknown as OAuthClerk, { strategy: "oauth_google", returnPath: null, complete: "/home" });
    assert.equal(none?.error.code, "clerk_unavailable");
    const log: unknown[] = [];
    const err = await signInWithOAuth(clerkWith(log, new TypeError("Failed to fetch")), { strategy: "oauth_google", returnPath: null, complete: "/home" });
    assert.equal(err?.error.code, "network_error");
  });
});

describe("sign-up and verify (Core 3 steps)", () => {
  const md = { signupSource: null, planIntent: null, v: 1 as const };

  it("create (a new sign-up, not password(), which PATCHes one in progress) and send the email code", async () => {
    const f = fakeSignUp();
    assert.deepEqual(await signUpWithPassword(f.signUp, { emailAddress: "n@b.c", password: "pw-long-1", unsafeMetadata: md }), { kind: "verify" });
    assert.deepEqual(f.calls, ['create {"emailAddress":"n@b.c","password":"pw-long-1","unsafeMetadata":{"signupSource":null,"planIntent":null,"v":1}}', "sendEmailCode"]);
    assert.equal(hasPendingEmailVerification(f.signUp), true);
    assert.equal(hasPendingEmailVerification(fakeSignUp().signUp), false);
  });

  it("errors map to the sign-up board states; the code is not sent after a refused create", async () => {
    const f = fakeSignUp({ create: apiError("form_identifier_exists") });
    const out = await signUpWithPassword(f.signUp, { emailAddress: "t@b.c", password: "pw-long-1", unsafeMetadata: md });
    assert.equal(out.kind === "error" && out.error.state, "email_taken");
    assert.deepEqual(f.calls.length, 1);
  });

  it("change email updates the sign-up in progress, then sends a new code", async () => {
    const f = fakeSignUp();
    assert.deepEqual(await changeSignUpEmail(f.signUp, { emailAddress: "x@b.c" }), { kind: "verify" });
    assert.deepEqual(f.calls, ['update {"emailAddress":"x@b.c"}', "sendEmailCode"]);
  });

  it("verify: complete with a session → finalize; otherwise pending; wrong code mapped; resend", async () => {
    const done = fakeSignUp({ verifyEmailCode: { status: "complete", sessionId: "sess" } });
    assert.deepEqual(await verifyEmailCode(done.signUp, "123456"), { kind: "complete" });
    assert.deepEqual(done.calls, ['verifyEmailCode {"code":"123456"}', "finalize"]);
    assert.deepEqual(await verifyEmailCode(fakeSignUp({ verifyEmailCode: { status: "missing_requirements" } }).signUp, "123456"), { kind: "pending" });
    const wrong = await verifyEmailCode(fakeSignUp({ verifyEmailCode: apiError("form_code_incorrect") }).signUp, "000000");
    assert.equal(wrong.kind === "error" && wrong.error.state, "wrong_code");
    const r = fakeSignUp();
    assert.equal(await resendEmailCode(r.signUp), null);
    assert.deepEqual(r.calls, ["sendEmailCode"]);
  });
});

describe("reset password (Core 3 steps)", () => {
  it("a sign-in for the identifier, then the reset code", async () => {
    const f = fakeSignIn({ create: { status: "needs_first_factor" } });
    assert.equal(await sendResetCode(f.signIn, "a@b.c"), null);
    assert.deepEqual(f.calls, ['create {"identifier":"a@b.c"}', "reset.sendCode"]);
  });

  it("unknown email (create refused) and a Google-only account (no reset factor) keep Core 2's messages", async () => {
    const unknown = await sendResetCode(fakeSignIn({ create: apiError("form_identifier_not_found") }).signIn, "z@b.c");
    assert.equal(unknown?.error.state, "unknown_email");
    const noFactor = { error: Object.assign(new Error("Reset password email code factor not found"), { code: "factor_not_found" }) };
    const google = await sendResetCode(fakeSignIn({ create: { status: "needs_first_factor" }, "reset.sendCode": noFactor }).signIn, "g@b.c");
    assert.equal(google?.error.oauthOnly, true);
    assert.equal(google?.error.message, "This account signs in with Google. No password to reset.");
  });

  it("code, then the new password signing other sessions out; a code already accepted is not attempted twice", async () => {
    const f = fakeSignIn({ "reset.verifyCode": { status: "needs_new_password" }, "reset.submitPassword": { status: "complete", sessionId: "sess_9" } });
    assert.deepEqual(await resetWithCode(f.signIn, { code: "111111", password: "new-pass-1" }), { kind: "done", sessionId: "sess_9" });
    assert.deepEqual(f.calls, ['reset.verifyCode {"code":"111111"}', 'reset.submitPassword {"password":"new-pass-1","signOutOfOtherSessions":true}']);

    const again = fakeSignIn({ "reset.submitPassword": apiError("form_password_pwned") });
    again.state.status = "needs_new_password";
    const weak = await resetWithCode(again.signIn, { code: "111111", password: "password" });
    assert.equal(weak.kind === "error" && weak.error.state, "weak_password");
    assert.deepEqual(again.calls, ['reset.submitPassword {"password":"password","signOutOfOtherSessions":true}']);

    const wrong = await resetWithCode(fakeSignIn({ "reset.verifyCode": apiError("form_code_incorrect") }).signIn, { code: "0", password: "x" });
    assert.equal(wrong.kind === "error" && wrong.error.state, "wrong_code");
  });
});
