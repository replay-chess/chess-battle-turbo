// The Clerk JS flows of Settings › Account (phase-10 plan §5.2 "Settings › Account": email change and password).
// Written against a structural slice of Clerk's `UserResource` so the steps and their error mapping are unit-tested
// with a fake (clerk-flows.test.ts): no live Clerk account is ever changed by a test. The database follows an email
// change through Clerk's `user.updated` webhook (P10-WP5 web side); nothing here calls our API.
//
//   start   user.createEmailAddress({ email }) → emailAddress.prepareVerification({ strategy: "email_code" })
//   resend  emailAddress.prepareVerification({ strategy: "email_code" })
//   confirm emailAddress.attemptVerification({ code }) → user.update({ primaryEmailAddressId }) → old.destroy()
//           (best effort: a failed destroy leaves a verified secondary address, harmless)
//   password user.updatePassword({ currentPassword?, newPassword, signOutOfOtherSessions: true })
//
// Each call may answer Clerk's step-up (`session_reverification_required`); the component wraps the flow in
// `useReverification`, which catches that error, shows Clerk's dialog and runs the flow again.
import { ACCOUNT_COPY as C } from "./copy";
import { clerkErrorCode, looksLikeEmail } from "./model";

export interface EmailAddressLike {
  id: string;
  emailAddress: string;
  prepareVerification(params: { strategy: "email_code" }): Promise<unknown>;
  attemptVerification(params: { code: string }): Promise<{ verification?: { status?: string | null } | null } | unknown>;
  destroy(): Promise<unknown>;
}

export interface ClerkUserLike {
  primaryEmailAddressId: string | null;
  emailAddresses: readonly EmailAddressLike[];
  passwordEnabled: boolean;
  createEmailAddress(params: { email: string }): Promise<EmailAddressLike>;
  update(params: { primaryEmailAddressId: string }): Promise<unknown>;
  updatePassword(params: { currentPassword?: string; newPassword: string; signOutOfOtherSessions?: boolean }): Promise<unknown>;
}

export class FlowError extends Error {
  constructor(
    message: string,
    readonly field: "email" | "code" | "current" | "new" | "form",
  ) {
    super(message);
    this.name = "FlowError";
  }
}

/** Clerk's step-up error must reach `useReverification` untouched (it retries the whole flow). */
function isStepUp(err: unknown): boolean {
  return clerkErrorCode(err) === "session_reverification_required";
}

function emailError(err: unknown): never {
  if (isStepUp(err)) throw err;
  const code = clerkErrorCode(err);
  if (code === "form_identifier_exists" || code === "email_address_exists") throw new FlowError(C.emailTaken, "email");
  if (code === "form_param_format_invalid" || code === "form_param_nil") throw new FlowError(C.emailInvalid, "email");
  if (code === "form_code_incorrect" || code === "verification_failed" || code === "verification_expired" || code === "form_param_max_length_exceeded") {
    throw new FlowError(C.codeBad, "code");
  }
  throw new FlowError(C.emailGeneric, "form");
}

/** Adds the new address and sends it a 6-digit code. Refuses an address the member already uses as primary. */
export async function startEmailChange(user: ClerkUserLike, raw: string): Promise<EmailAddressLike> {
  const email = raw.trim();
  if (!looksLikeEmail(email)) throw new FlowError(C.emailInvalid, "email");
  const primary = user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId);
  if (primary && primary.emailAddress.toLowerCase() === email.toLowerCase()) throw new FlowError(C.emailSame, "email");
  try {
    // An unverified leftover of an earlier attempt is reused rather than created twice (Clerk refuses the duplicate).
    const existing = user.emailAddresses.find((e) => e.emailAddress.toLowerCase() === email.toLowerCase());
    const address = existing ?? (await user.createEmailAddress({ email }));
    await address.prepareVerification({ strategy: "email_code" });
    return address;
  } catch (err) {
    emailError(err);
  }
}

export async function resendEmailCode(address: EmailAddressLike): Promise<void> {
  try {
    await address.prepareVerification({ strategy: "email_code" });
  } catch (err) {
    emailError(err);
  }
}

/** Verifies the code, makes the address primary and removes the old one. Returns the new address. */
export async function confirmEmailChange(user: ClerkUserLike, address: EmailAddressLike, rawCode: string): Promise<string> {
  const code = rawCode.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(code)) throw new FlowError(C.codeBad, "code");
  const oldId = user.primaryEmailAddressId;
  try {
    const res = (await address.attemptVerification({ code })) as { verification?: { status?: string | null } | null } | undefined;
    const status = res && typeof res === "object" ? res.verification?.status : undefined;
    if (status && status !== "verified") throw new FlowError(C.codeBad, "code");
    await user.update({ primaryEmailAddressId: address.id });
  } catch (err) {
    if (err instanceof FlowError) throw err;
    emailError(err);
  }
  const old = user.emailAddresses.find((e) => e.id === oldId && e.id !== address.id);
  if (old) {
    try {
      await old.destroy();
    } catch {
      // Best effort: the old address stays as a verified secondary one.
    }
  }
  return address.emailAddress;
}

export const PASSWORD_MIN = 8;

export type PasswordInput = { current: string; next: string; repeat: string };

/** The dialog's own checks before Clerk is asked (`current` is needed only when a password exists). */
export function passwordProblem(input: PasswordInput, hasPassword: boolean): FlowError | null {
  if (hasPassword && !input.current) return new FlowError(C.pwdWrong, "current");
  if (input.next.length < PASSWORD_MIN) return new FlowError(C.pwdShort, "new");
  if (input.next !== input.repeat) return new FlowError(C.pwdMismatch, "new");
  return null;
}

export async function savePassword(user: ClerkUserLike, input: PasswordInput): Promise<void> {
  const problem = passwordProblem(input, user.passwordEnabled);
  if (problem) throw problem;
  try {
    await user.updatePassword({
      ...(user.passwordEnabled ? { currentPassword: input.current } : {}),
      newPassword: input.next,
      signOutOfOtherSessions: true,
    });
  } catch (err) {
    if (isStepUp(err)) throw err;
    const code = clerkErrorCode(err);
    if (code === "form_password_incorrect") throw new FlowError(C.pwdWrong, "current");
    if (code === "form_password_length_too_short") throw new FlowError(C.pwdShort, "new");
    if (code === "form_password_pwned" || code === "form_password_validation_failed" || code === "form_password_not_strong_enough") {
      throw new FlowError(C.pwdWeak, "new");
    }
    throw new FlowError(C.pwdGeneric, "form");
  }
}
