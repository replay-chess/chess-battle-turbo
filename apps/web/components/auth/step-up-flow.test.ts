// fix-r17 F1: the "confirm it's you" flow against a fake Clerk session (no live Clerk account is touched).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  STEP_UP_COPY,
  attemptStepUp,
  beginStepUp,
  sendStepUpCode,
  stateOf,
  stepUpErrorCopy,
  stepUpOutcomeCopy,
  type StepUpSession,
  type StepUpVerification,
} from "./step-up-flow";

const EMAIL = { strategy: "email_code", emailAddressId: "idn_1", safeIdentifier: "j***@example.test" };
const PASSWORD = { strategy: "password" };

function fake(first: StepUpVerification, after: StepUpVerification) {
  const calls: { op: string; params: unknown }[] = [];
  const session: StepUpSession = {
    startVerification: async (p) => (calls.push({ op: "start", params: p }), first),
    prepareFirstFactorVerification: async (p) => (calls.push({ op: "prepare1", params: p }), first),
    attemptFirstFactorVerification: async (p) => (calls.push({ op: "attempt1", params: p }), after),
    prepareSecondFactorVerification: async (p) => (calls.push({ op: "prepare2", params: p }), after),
    attemptSecondFactorVerification: async (p) => (calls.push({ op: "attempt2", params: p }), { status: "complete" }),
  };
  return { session, calls };
}

describe("step-up flow", () => {
  test("an email-code account is offered the email code first (Clerk's modal showed a password only)", async () => {
    const { session, calls } = fake({ status: "needs_first_factor", supportedFirstFactors: [PASSWORD, EMAIL] }, { status: "complete" });
    const st = await beginStepUp(session, "second_factor");
    assert.equal(st.kind, "factor");
    if (st.kind !== "factor") return;
    assert.deepEqual(
      st.factors.map((f) => f.strategy),
      ["email_code", "password"],
    );
    await sendStepUpCode(session, "first", st.factors[0]!);
    assert.deepEqual(calls[1], { op: "prepare1", params: { strategy: "email_code", emailAddressId: "idn_1" } });
    assert.deepEqual(await attemptStepUp(session, "first", st.factors[0]!, " 424 242 "), { kind: "done" });
    assert.deepEqual(calls[2], { op: "attempt1", params: { strategy: "email_code", code: "424242" } });
  });

  test("the password stays available, and a second factor follows when the account has one", async () => {
    const { session, calls } = fake(
      { status: "needs_first_factor", supportedFirstFactors: [PASSWORD] },
      { status: "needs_second_factor", supportedSecondFactors: [{ strategy: "backup_code" }, { strategy: "totp" }] },
    );
    const st = await beginStepUp(session, undefined);
    assert.deepEqual(calls[0], { op: "start", params: { level: "second_factor" } }, "no level → Clerk's strict level");
    if (st.kind !== "factor") return assert.fail("expected a factor");
    const next = await attemptStepUp(session, "first", st.factors[0]!, "pw with spaces ");
    assert.deepEqual(calls[1], { op: "attempt1", params: { strategy: "password", password: "pw with spaces " } }, "a password is sent as typed");
    assert.equal(next.kind, "factor");
    if (next.kind !== "factor") return;
    assert.equal(next.stage, "second");
    assert.deepEqual(
      next.factors.map((f) => f.strategy),
      ["totp", "backup_code"],
    );
    assert.deepEqual(await attemptStepUp(session, "second", next.factors[0]!, "123456"), { kind: "done" });
  });

  test("an already-fresh session is done at once; unsupported factors are not offered", () => {
    assert.deepEqual(stateOf({ status: "complete" }), { kind: "done" });
    const st = stateOf({ status: "needs_first_factor", supportedFirstFactors: [{ strategy: "passkey" }, { strategy: "enterprise_sso" }] });
    assert.deepEqual(st, { kind: "factor", stage: "first", factors: [] });
  });

  test("copy: Clerk errors mapped (never the raw message); the callers' outcome for a closed or refused step-up", () => {
    assert.equal(stepUpErrorCopy({ errors: [{ code: "form_code_incorrect" }] }), "That code isn't right. Check it and try again.");
    assert.equal(stepUpErrorCopy({ errors: [{ code: "form_password_incorrect" }] }), "That password isn't right.");
    assert.equal(stepUpErrorCopy(new Error("boom")), "We couldn't confirm it's you. Try again.");
    assert.equal(stepUpOutcomeCopy({ code: "reverification_cancelled" }), "You didn't confirm it's you, so nothing changed.");
    assert.match(stepUpOutcomeCopy({ code: "reverification_required" })!, /^We couldn't confirm it's you, so nothing changed/);
    assert.equal(stepUpOutcomeCopy({ code: "conflict" }), null);
    assert.equal(STEP_UP_COPY.intro("cancel this tournament"), "To cancel this tournament, confirm it's you.");
    assert.equal(STEP_UP_COPY.option(EMAIL as never), "Email a code to j***@example.test");
  });
});
