// The step-up ("confirm it's you") flow behind every action that needs a recent verification (fix-r16 tester re-check
// F1): admin cancel with players, archive, suspend; account deletion; email and password changes. It replaces Clerk's
// own reverification modal, which offered a password only to accounts that sign in with an email code, and never
// opened at all when clerk-js had not finished loading (`useReverification` then waited forever: "Cancelling…").
//
// Written against a structural slice of Clerk's `SessionResource` (startVerification, prepare/attempt first and second
// factor) so the steps, the factor order and the error copy are unit-tested with a fake (step-up-flow.test.ts).
//
//   begin    session.startVerification({ level })            → done, or the factors the account actually has
//   send     session.prepareFirstFactorVerification(email | phone code) / prepareSecondFactorVerification(phone)
//   attempt  session.attemptFirstFactorVerification / attemptSecondFactorVerification → done, or the second factor
import { clerkErrorCode } from "@/features/account/model";

export type StepUpLevel = "first_factor" | "second_factor" | "multi_factor";

export type StepUpFactor =
  | {
      strategy: "email_code";
      emailAddressId: string;
      safeIdentifier: string | null;
    }
  | {
      strategy: "phone_code";
      phoneNumberId: string;
      safeIdentifier: string | null;
    }
  | { strategy: "password" }
  | { strategy: "totp" }
  | { strategy: "backup_code" };

export type StepUpStage = "first" | "second";
export type StepUpState =
  | { kind: "done" }
  | { kind: "factor"; stage: StepUpStage; factors: StepUpFactor[] };

type RawFactor = {
  strategy?: unknown;
  emailAddressId?: unknown;
  phoneNumberId?: unknown;
  safeIdentifier?: unknown;
};
export interface StepUpVerification {
  status: "needs_first_factor" | "needs_second_factor" | "complete" | string;
  supportedFirstFactors?: readonly RawFactor[] | null;
  supportedSecondFactors?: readonly RawFactor[] | null;
}

export interface StepUpSession {
  startVerification(params: {
    level: StepUpLevel;
  }): Promise<StepUpVerification>;
  prepareFirstFactorVerification(
    params: Record<string, unknown>,
  ): Promise<StepUpVerification>;
  attemptFirstFactorVerification(
    params: Record<string, unknown>,
  ): Promise<StepUpVerification>;
  prepareSecondFactorVerification(
    params: Record<string, unknown>,
  ): Promise<StepUpVerification>;
  attemptSecondFactorVerification(
    params: Record<string, unknown>,
  ): Promise<StepUpVerification>;
}

/** Codes first (the way these accounts sign in), the password after; the second factor: app, text, backup code. */
const FIRST_ORDER = ["email_code", "phone_code", "password"] as const;
const SECOND_ORDER = ["totp", "phone_code", "backup_code"] as const;

function factorOf(raw: RawFactor): StepUpFactor | null {
  const safe =
    typeof raw.safeIdentifier === "string" ? raw.safeIdentifier : null;
  switch (raw.strategy) {
    case "email_code":
      return typeof raw.emailAddressId === "string"
        ? {
            strategy: "email_code",
            emailAddressId: raw.emailAddressId,
            safeIdentifier: safe,
          }
        : null;
    case "phone_code":
      return typeof raw.phoneNumberId === "string"
        ? {
            strategy: "phone_code",
            phoneNumberId: raw.phoneNumberId,
            safeIdentifier: safe,
          }
        : null;
    case "password":
      return { strategy: "password" };
    case "totp":
      return { strategy: "totp" };
    case "backup_code":
      return { strategy: "backup_code" };
    default:
      return null; // passkeys and enterprise SSO are not offered here
  }
}

function ordered(
  raw: readonly RawFactor[] | null | undefined,
  order: readonly string[],
): StepUpFactor[] {
  const out = (raw ?? [])
    .map(factorOf)
    .filter((f): f is StepUpFactor => f !== null && order.includes(f.strategy));
  return out.sort(
    (a, b) => order.indexOf(a.strategy) - order.indexOf(b.strategy),
  );
}

/** The next screen for a verification Clerk answered with. */
export function stateOf(v: StepUpVerification): StepUpState {
  if (v.status === "complete") return { kind: "done" };
  if (v.status === "needs_second_factor")
    return {
      kind: "factor",
      stage: "second",
      factors: ordered(v.supportedSecondFactors, SECOND_ORDER),
    };
  return {
    kind: "factor",
    stage: "first",
    factors: ordered(v.supportedFirstFactors, FIRST_ORDER),
  };
}

export async function beginStepUp(
  session: StepUpSession,
  level: StepUpLevel | undefined,
): Promise<StepUpState> {
  return stateOf(
    await session.startVerification({ level: level ?? "second_factor" }),
  );
}

/** A factor that needs a code sent first. */
export function sendsCode(f: StepUpFactor): boolean {
  return f.strategy === "email_code" || f.strategy === "phone_code";
}

/** Sends the code of an email or text factor (nothing for the others). */
export async function sendStepUpCode(
  session: StepUpSession,
  stage: StepUpStage,
  f: StepUpFactor,
): Promise<void> {
  if (f.strategy === "email_code")
    await session.prepareFirstFactorVerification({
      strategy: "email_code",
      emailAddressId: f.emailAddressId,
    });
  else if (f.strategy === "phone_code" && stage === "first")
    await session.prepareFirstFactorVerification({
      strategy: "phone_code",
      phoneNumberId: f.phoneNumberId,
    });
  else if (f.strategy === "phone_code")
    await session.prepareSecondFactorVerification({
      strategy: "phone_code",
      phoneNumberId: f.phoneNumberId,
    });
}

export async function attemptStepUp(
  session: StepUpSession,
  stage: StepUpStage,
  f: StepUpFactor,
  value: string,
): Promise<StepUpState> {
  const v = value.trim();
  const params =
    f.strategy === "password"
      ? { strategy: "password", password: value }
      : { strategy: f.strategy, code: v.replace(/\s+/g, "") };
  const out =
    stage === "first"
      ? await session.attemptFirstFactorVerification(params)
      : await session.attemptSecondFactorVerification(params);
  return stateOf(out);
}

export const STEP_UP_COPY = {
  title: "Confirm It's You",
  intro: (action: string) => `To ${action}, confirm it's you.`,
  sentEmail: (to: string | null) =>
    to
      ? `We sent a 6-digit code to ${to}.`
      : "We sent a 6-digit code to your email.",
  sentPhone: (to: string | null) =>
    to
      ? `We texted a 6-digit code to ${to}.`
      : "We texted a 6-digit code to your phone.",
  totp: "Enter the 6-digit code from your authenticator app.",
  backup: "Enter one of your backup codes.",
  password: "Enter your password.",
  codeLabel: "Code",
  passwordLabel: "Password",
  confirm: "Confirm",
  confirming: "Checking…",
  cancel: "Cancel",
  resend: "Send a New Code",
  other: "Use Another Method",
  noFactor:
    "This account has no way to confirm it here. Sign out and sign in again, then try once more.",
  starting: "One moment…",
  option: (f: StepUpFactor): string =>
    f.strategy === "email_code"
      ? `Email a code${f.safeIdentifier ? ` to ${f.safeIdentifier}` : ""}`
      : f.strategy === "phone_code"
        ? `Text a code${f.safeIdentifier ? ` to ${f.safeIdentifier}` : ""}`
        : f.strategy === "password"
          ? "Use your password"
          : f.strategy === "totp"
            ? "Use your authenticator app"
            : "Use a backup code",
} as const;

/** What the dialog says when a Clerk call fails (never the raw Clerk message). */
export function stepUpErrorCopy(err: unknown): string {
  const code = clerkErrorCode(err);
  if (code === "form_code_incorrect" || code === "verification_failed")
    return "That code isn't right. Check it and try again.";
  if (
    code === "form_password_incorrect" ||
    code === "form_password_validation_failed"
  )
    return "That password isn't right.";
  if (code === "verification_expired")
    return "That code has expired. Send a new one.";
  if (
    code === "too_many_requests" ||
    code === "rate_limit_exceeded" ||
    code === "user_locked"
  )
    return "Too many tries. Wait a minute and try again.";
  return "We couldn't confirm it's you. Try again.";
}

/** The error `useStepUp` throws when the person closes the step-up without confirming (Clerk's own code). */
export function isStepUpCancelled(err: unknown): boolean {
  return (
    !!err &&
    typeof err === "object" &&
    (err as { code?: unknown }).code === "reverification_cancelled"
  );
}

/** The step-up was refused again after a confirmation (the server still wants one): thrown by `useStepUp`. */
export function isStepUpRefused(err: unknown): boolean {
  return (
    !!err &&
    typeof err === "object" &&
    (err as { code?: unknown }).code === "reverification_required"
  );
}

/** The copy every caller shows when the step-up ends without the action (closed, or refused again). */
export const STEP_UP_NOT_DONE = {
  cancelled: "You didn't confirm it's you, so nothing changed.",
  refused:
    "We couldn't confirm it's you, so nothing changed. Sign out and sign in again, then try once more.",
} as const;

/** The callers' copy for a step-up error, or null when the error is something else. */
export function stepUpOutcomeCopy(err: unknown): string | null {
  if (isStepUpCancelled(err)) return STEP_UP_NOT_DONE.cancelled;
  if (isStepUpRefused(err)) return STEP_UP_NOT_DONE.refused;
  return null;
}
