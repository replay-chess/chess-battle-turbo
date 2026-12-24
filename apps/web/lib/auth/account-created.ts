// `account_created` and the sign-up attribution (phase-11 plan §7.7, §10.2, S12 "Attribution"; owner WP-C).
//
// A users row is created exactly once per Clerk user: by the Clerk `user.created` webhook or by the first request
// (provisionUser(), the architecture §5.10 race). Both paths learn whether THEIR insert created the row (`claims:
// "new"` from lib/webhooks/clerk-events.ts: a P2002 race re-reads and reports "sync"), and only that path calls
// recordAccountCreated(), from after(). So the event is sent once, and `User.signupSource` is written once:
//   1. `UPDATE users SET "signupSource" = $1 WHERE id = $2 AND "signupSource" IS NULL` (allowlisted, ≤ 200 chars;
//      nothing when the metadata has none);
//   2. `account_created { method, signup_source }`, no device properties, through the consent gate: nobody has been
//      asked yet at this point, so it is a count without the account's reference. Skipped without a PostHog key.
// Server code only (posthog-node, Prisma); never throws.
import type { AuthServerEventName, EventProps } from "@repo/analytics";
import { serverAppEnv, serverCapturer } from "@/lib/analytics/server-capture";
import { NATIVE_SIGNUP_SOURCES, signupSourceFromMetadata, signupSourceKind, type NativeSignupSource } from "./signup-source";

/** The Clerk user fields this reads: webhook `UserJSON` (snake case) or Backend API `User` (camel case). */
export type SignupUserShape = {
  unsafe_metadata?: unknown;
  unsafeMetadata?: unknown;
  external_accounts?: ReadonlyArray<{ provider?: unknown }> | null;
  externalAccounts?: ReadonlyArray<{ provider?: unknown }> | null;
  password_enabled?: unknown;
  passwordEnabled?: unknown;
};

export type CreatedAccount = { userId: bigint; userRef: string; user: SignupUserShape | unknown };

type AccountCreatedProps = EventProps<"account_created">;

function asShape(user: unknown): SignupUserShape {
  return user && typeof user === "object" ? (user as SignupUserShape) : {};
}

/** google | apple when the user signed up through that provider, else password. */
export function signupMethodOf(user: unknown): AccountCreatedProps["method"] {
  const u = asShape(user);
  const accounts = [...(u.external_accounts ?? []), ...(u.externalAccounts ?? [])];
  const providers = accounts.map((a) => String(a?.provider ?? "")).map((p) => p.replace(/^oauth_/, ""));
  if (providers.includes("google")) return "google";
  if (providers.includes("apple")) return "apple";
  return "password";
}

/** The allowlisted `signupSource` of the user's unsafe metadata, or null. */
export function signupSourceOf(user: unknown): string | null {
  const u = asShape(user);
  return signupSourceFromMetadata(u.unsafe_metadata ?? u.unsafeMetadata);
}

export function accountCreatedProps(user: unknown): AccountCreatedProps {
  return { method: signupMethodOf(user), signup_source: signupSourceKind(signupSourceOf(user)) };
}

export type AccountCreatedDeps = {
  /** Writes `signupSource` when the row has none (1 statement). */
  writeSignupSource(userId: bigint, source: string): Promise<void>;
  capture(event: AuthServerEventName, props: AccountCreatedProps, distinctId: string): Promise<void>;
};

const isNative = (source: string): source is NativeSignupSource => (NATIVE_SIGNUP_SOURCES as readonly string[]).includes(source);

/**
 * The stored mark `prefs.ai.app` of an account made in an app: the review-text job (which sees no client) then sends
 * nothing to the AI provider before the member has answered the app's AI question (docs/native R16; contracts
 * aiBackgroundAllowed). It is not on the wire, so the version stays; the first PATCH of preferences keeps it.
 */
export async function markNativeAccount(userId: bigint): Promise<void> {
  const { prisma } = await import("@/lib/prisma");
  await prisma.$executeRaw`
    INSERT INTO user_settings ("userId", prefs, "updatedAt")
    VALUES (${userId}, '{"v":1,"ai":{"app":true}}'::jsonb, (now() AT TIME ZONE 'UTC'))
    ON CONFLICT ("userId") DO UPDATE SET prefs = jsonb_set(
      CASE WHEN jsonb_typeof(user_settings.prefs) = 'object' THEN user_settings.prefs ELSE '{"v":1}'::jsonb END, '{ai}',
      (CASE WHEN jsonb_typeof(user_settings.prefs -> 'ai') = 'object' THEN user_settings.prefs -> 'ai' ELSE '{}'::jsonb END)
        || '{"app":true}'::jsonb, true)`;
}

/** `UPDATE users SET "signupSource" = $1 WHERE id = $2 AND "signupSource" IS NULL`; an app's account is also marked. */
export async function writeSignupSource(userId: bigint, source: string): Promise<void> {
  const { prisma } = await import("@/lib/prisma");
  const { count } = await prisma.user.updateMany({ where: { id: userId, signupSource: null }, data: { signupSource: source } });
  if (count > 0 && isNative(source)) await markNativeAccount(userId);
}

/** How new an account must be for claimNativeSignupSource() to name its source. */
export const NATIVE_SIGNUP_CLAIM_MS = 24 * 3_600_000;

/**
 * The native apps' fallback (docs/native, 02-auth-account-billing.md §13 item 3): "Continue with Google / Apple" in an
 * app can create the Clerk user without `unsafeMetadata`, so the first onboarding call from an app names the source of an
 * account that has none and is under a day old. An older or already attributed account never changes (one statement).
 */
export async function claimNativeSignupSource(userId: bigint, platform: NativeSignupSource, now: Date): Promise<void> {
  const { prisma } = await import("@/lib/prisma");
  const { count } = await prisma.user.updateMany({
    where: { id: userId, signupSource: null, createdAt: { gt: new Date(now.getTime() - NATIVE_SIGNUP_CLAIM_MS) } },
    data: { signupSource: platform },
  });
  if (count > 0) await markNativeAccount(userId);
}

const defaultDeps: AccountCreatedDeps = {
  writeSignupSource,
  async capture(event, props, distinctId) {
    const client = await serverCapturer();
    if (!client) return;
    client.capture({ distinctId, event, properties: { ...props, app_env: serverAppEnv() } });
    await client.flush();
  },
};

/** Step 1 and 2 above. Call it inside after(), only when this path's insert created the row. Never throws. */
export async function recordAccountCreated(created: CreatedAccount, deps: AccountCreatedDeps = defaultDeps): Promise<void> {
  const source = signupSourceOf(created.user);
  if (source) {
    try {
      await deps.writeSignupSource(created.userId, source);
    } catch {
      // Attribution is best-effort: the account exists either way.
    }
  }
  try {
    await deps.capture("account_created", accountCreatedProps(created.user), created.userRef);
  } catch {
    // Telemetry never fails provisioning.
  }
}

/** Schedules recordAccountCreated() after the response (route handlers, RSC); outside a request scope it runs now. */
export async function scheduleAccountCreated(created: CreatedAccount): Promise<void> {
  try {
    const { after } = await import("next/server");
    after(() => recordAccountCreated(created));
  } catch {
    // No request scope (scripts, tests without a scope): record it inline.
    await recordAccountCreated(created);
  }
}
