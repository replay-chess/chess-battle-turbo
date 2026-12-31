// `account_created` and the sign-up attribution (phase-11 plan §7.7, §10.2, S12 "Attribution"; owner WP-C).
//
// A users row is created exactly once per Clerk user: by the Clerk `user.created` webhook or by the first request
// (provisionUser(), the architecture §5.10 race). Both paths learn whether THEIR insert created the row (`claims:
// "new"` from lib/webhooks/clerk-events.ts: a P2002 race re-reads and reports "sync"), and only that path calls
// recordAccountCreated(), from after(). So the event is sent once, and `User.signupSource` is written once:
//   1. `UPDATE users SET "signupSource" = $1 WHERE id = $2 AND "signupSource" IS NULL` (allowlisted, ≤ 200 chars;
//      nothing when the metadata has none);
//   2. posthog-node `account_created { method, signup_source }`, distinct_id = the user's referenceId, no device
//      properties (consent-exempt server event, plan Q10). Skipped without a PostHog key.
// Server code only (posthog-node, Prisma); never throws.
import type { AuthServerEventName, EventProps } from "@repo/analytics";
import type { PersonProps } from "@/lib/analytics/server-capture";
import { firstTouchFromMetadata, signupSourceFromMetadata, signupSourceKind } from "./signup-source";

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

/**
 * `account_created` properties. fix-r28: plus the first-touch campaign values and referring host from
 * `unsafeMetadata.ft` (each checked again here; present only for a visitor who allowed analytics before signing up).
 */
export function accountCreatedProps(user: unknown): AccountCreatedProps {
  const u = asShape(user);
  return {
    method: signupMethodOf(user),
    signup_source: signupSourceKind(signupSourceOf(user)),
    ...firstTouchFromMetadata(u.unsafe_metadata ?? u.unsafeMetadata),
  };
}

/** `account_relinked` properties (fix-r28): the same method and source, no campaign values (it is not a new account). */
export function accountRelinkedProps(user: unknown): EventProps<"account_relinked"> {
  return { method: signupMethodOf(user), signup_source: signupSourceKind(signupSourceOf(user)) };
}

/**
 * The person properties `account_created` sets once (fix-r28): the sign-up day (UTC, `YYYY-MM-DD`), method and source.
 * `$set_once`: a later event never overwrites them.
 */
export function signupPersonProps(props: Pick<AccountCreatedProps, "method" | "signup_source">, now: Date = new Date()): PersonProps {
  return { setOnce: { signup_date: now.toISOString().slice(0, 10), signup_method: props.method, signup_source: props.signup_source } };
}

export type AccountCreatedDeps = {
  /** Writes `signupSource` when the row has none (1 statement). */
  writeSignupSource(userId: bigint, source: string): Promise<void>;
  capture(
    event: AuthServerEventName,
    props: AccountCreatedProps | EventProps<"account_relinked">,
    distinctId: string,
    person?: PersonProps,
  ): Promise<void>;
};

type Capturer = { capture(e: { distinctId: string; event: string; properties: Record<string, unknown> }): void; flush(): Promise<void> };
let capturer: Capturer | null | undefined;

async function getCapturer(): Promise<Capturer | null> {
  if (capturer !== undefined) return capturer;
  const key = process.env.POSTHOG_PROJECT_KEY || process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) {
    capturer = null;
    return capturer;
  }
  const { PostHog } = await import("posthog-node");
  capturer = new PostHog(key, {
    host: process.env.POSTHOG_HOST || "https://us.i.posthog.com",
    flushAt: 1,
    flushInterval: 0,
    disableGeoip: true,
  });
  return capturer;
}

function appEnv(): "local" | "dev" | "test" | "production" {
  const env = process.env.NEXT_PUBLIC_APP_ENV;
  return env === "dev" || env === "test" || env === "production" ? env : "local";
}

/** `UPDATE users SET "signupSource" = $1 WHERE id = $2 AND "signupSource" IS NULL` (one statement). */
export async function writeSignupSource(userId: bigint, source: string): Promise<void> {
  const { prisma } = await import("@/lib/prisma");
  await prisma.user.updateMany({ where: { id: userId, signupSource: null }, data: { signupSource: source } });
}

const defaultDeps: AccountCreatedDeps = {
  writeSignupSource,
  async capture(event, props, distinctId, person) {
    const client = await getCapturer();
    if (!client) return;
    const { personProperties } = await import("@/lib/analytics/server-capture");
    client.capture({ distinctId, event, properties: { ...props, app_env: appEnv(), ...personProperties(person) } });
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
    const props = accountCreatedProps(created.user);
    await deps.capture("account_created", props, created.userRef, signupPersonProps(props));
  } catch {
    // Telemetry never fails provisioning.
  }
}

/**
 * fix-r28: `account_relinked`, when a new Clerk user was linked to an EXISTING users row by its verified primary email
 * (no row was inserted, so `account_created` is not sent). Call it inside after(). Never throws.
 */
export async function recordAccountRelinked(
  relinked: Pick<CreatedAccount, "userRef" | "user">,
  deps: Pick<AccountCreatedDeps, "capture"> = defaultDeps,
): Promise<void> {
  try {
    await deps.capture("account_relinked", accountRelinkedProps(relinked.user), relinked.userRef);
  } catch {
    // Telemetry never fails provisioning.
  }
}

/** Schedules recordAccountRelinked() after the response; outside a request scope it runs now. */
export async function scheduleAccountRelinked(relinked: Pick<CreatedAccount, "userRef" | "user">): Promise<void> {
  try {
    const { after } = await import("next/server");
    after(() => recordAccountRelinked(relinked));
  } catch {
    await recordAccountRelinked(relinked);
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
