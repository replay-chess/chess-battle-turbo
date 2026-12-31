/**
 * set-membership (phase-07 plan 6.6; owner test T9, the coach paywall spec): flips a pool user's (or S's) membership
 * while a page is open, the way a billing webhook would, so the open coach reacts in place.
 *
 *   cd apps/web
 *   npx tsx scripts/dev/set-membership.ts --user <E2E_POOL_NN|NN|S|pool email> --status active|trialing|expired|on_hold [--dry-run]
 *
 * Guards, all before any write (a unit test proves each refusal):
 *   - the app is not production: `isNonProdApp()` (lib/billing/products.ts) on NEXT_PUBLIC_APP_ENV from the shell, else
 *     .env.development.local — `production`, an unknown value, or unset in a production Node build refuse;
 *   - the database is the Neon dev endpoint or a local Postgres (@repo/db/seed-guards `isDevHost` / `isLocalHost`, the
 *     check every dev tool uses; plan 6.6's "the dev branch host" — interface-check §6 item 5); DIRECT_URL (else
 *     DATABASE_URL) from the shell, else .env.development.local, never .env.local; hosts only are printed;
 *   - the user-count tripwire; only pool users and S (shared users A–R, the admin and real users are refused, as the
 *     persona tool does).
 * Then, in one transaction, the membership columns (P1/P4 names: plan, planInterval, subscriptionId, subscriptionStatus,
 * subscriptionProductId, currentPeriodEnd, cancelAtPeriodEnd, subscriptionUpdatedAt, the trial columns,
 * subscriptionSourceAt cleared so the next real webhook is never judged stale, membershipEndedAt moved forward on
 * entitled → not entitled as P4's fan-out does). After the commit:
 *   - Clerk claims are synced only with a development key (sk_test_) and a Clerk user id (P1 `computeClaims`);
 *   - `entitlement:changed` with P4's exact payload `{v:1, entitlement, subscriptionUpdatedAt}` (the wire Entitlement
 *     /api/me sends: membership.ts `entitlementOf` over entitlement-rules' summary), validated as lib/billing/emit.ts
 *     does, goes to the user room through POST /internal/emit, signed by internalFetch() with kid `web` (the only kid
 *     the socket accepts for this event; any other signing kid is refused here, not sent). The socket origin is
 *     NEXT_PUBLIC_WEBSOCKET_URL's HTTP twin.
 */
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse as parseEnv } from "dotenv";
import { EntitlementChangedEvent } from "@repo/contracts/socket/user";
import {
  DEV_ENV_FILE,
  MAX_TARGET_USERS,
  SeedGuardError,
  assertUserTripwire,
  hostOf,
  isDevHost,
  isLocalHost,
  resolveEnvVar,
} from "@repo/db/seed-guards";
import { computeClaims, type ClaimsRecord } from "../../lib/auth/claims";
import { entitlementOf, isPaywallEnabled } from "../../lib/auth/membership";
import { isEntitled, summarizeEntitlement, type EntitlementRecord } from "../../lib/billing/entitlement-rules";
import { TRIAL_DAYS, isInTrial } from "../../lib/billing/trial-rules";

// lib/billing/products.ts (isNonProdApp, getProductCatalog) starts with `import "server-only"`, a bundler guard with
// no meaning in a CLI: resolve it to an empty module here, as the unit tests of server modules do.
const SERVER_ONLY_STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: SERVER_ONLY_STUB, shortCircuit: true } : next(specifier, context)),
});

const DAY_MS = 86_400_000;
const LOCAL_PERIOD_DAYS = 30;
/** The e2e fixture product (P1's personas; the catalog accepts it outside production). */
const FIXTURE_PRODUCT = "e2e-fixture";

export const MEMBERSHIP_STATUSES = ["active", "trialing", "expired", "on_hold"] as const;
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

type Env = Readonly<Record<string, string | undefined>>;

/** The values this tool reads: the shell first, then .env.development.local (never .env.local). */
export const SET_MEMBERSHIP_ENV_KEYS = [
  "NEXT_PUBLIC_APP_ENV",
  "DIRECT_URL",
  "DATABASE_URL",
  "CLERK_SECRET_KEY",
  "INTERNAL_API_SECRET",
  "NEXT_PUBLIC_WEBSOCKET_URL",
  "BILLING_PAYWALL",
] as const;

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function devEnvFile(webDir: string = WEB_DIR): Record<string, string> {
  try {
    return parseEnv(readFileSync(path.join(webDir, DEV_ENV_FILE)));
  } catch {
    return {}; // CI and the tests have no env file: the shell provides the values.
  }
}

/** The shell's values with the file's filled in where the shell has none (dotenv's rule). */
export function resolveToolEnv(shell: Env = process.env, file: Record<string, string> = devEnvFile()): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const k of SET_MEMBERSHIP_ENV_KEYS) out[k] = shell[k] !== undefined && shell[k] !== "" ? shell[k] : file[k];
  return out;
}

/** The isNonProdApp() rule of lib/billing/products.ts (loaded lazily: that module is server-only). */
async function nonProdApp(appEnv: string | undefined, nodeEnv: string | undefined): Promise<boolean> {
  const { isNonProdApp } = await import("../../lib/billing/products");
  return isNonProdApp(appEnv, nodeEnv);
}

/**
 * Both guards (before any connection): a non-production app and a dev or local database. Returns the host; throws a
 * SeedGuardError naming the refused guard (never the URL).
 */
export async function assertSetMembershipAllowed(input: { appEnv: string | undefined; nodeEnv: string | undefined; databaseUrl: string | undefined }): Promise<string> {
  if (!(await nonProdApp(input.appEnv, input.nodeEnv))) {
    throw new SeedGuardError(`refusing: not a non-production app (NEXT_PUBLIC_APP_ENV=${input.appEnv ?? "unset"}, NODE_ENV=${input.nodeEnv ?? "unset"})`);
  }
  const host = hostOf(input.databaseUrl);
  if (!isDevHost(host) && !isLocalHost(host)) {
    throw new SeedGuardError(`refusing: database host ${host} is neither the Neon dev endpoint nor a local Postgres`);
  }
  return host;
}

/** The users columns this tool reads and writes. */
export interface MembershipRow extends EntitlementRecord {
  id: bigint;
  referenceId: string;
  email: string;
  role: string;
  googleId: string;
  onboarded: boolean;
  billingCustomerId: string | null;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  membershipEndedAt: Date | null;
}

export type MembershipColumns = Pick<
  MembershipRow,
  | "plan"
  | "planInterval"
  | "subscriptionId"
  | "subscriptionStatus"
  | "subscriptionProductId"
  | "currentPeriodEnd"
  | "cancelAtPeriodEnd"
  | "subscriptionUpdatedAt"
  | "trialStartedAt"
  | "trialEndsAt"
  | "membershipEndedAt"
>;

/**
 * The columns after the flip (pure). `active`: a paid member for 30 days (a running trial ends now); `trialing`: the
 * running trial, or a new 7-day one from now; `expired`: the subscription ended now (plan cleared, a running trial ends
 * now) — 402 `expired`, or `trial_used` for a trialist who never paid; `on_hold`: a failed renewal whose paid period
 * ended now — 402 `payment_failed`. `membershipEndedAt` moves to now on entitled → not entitled, never back.
 */
export function membershipColumns(status: MembershipStatus, current: MembershipRow, now: Date): MembershipColumns {
  const t = now.getTime();
  const inTrial = isInTrial(current, now);
  const subscriptionId = current.subscriptionId ?? `e2e_persona_${current.email}`;
  const product = current.subscriptionProductId ?? FIXTURE_PRODUCT;
  const trialNowEnds = inTrial ? now : current.trialEndsAt;
  let next: Omit<MembershipColumns, "membershipEndedAt">;
  switch (status) {
    case "active":
      next = {
        plan: "player",
        planInterval: "month",
        subscriptionId,
        subscriptionStatus: "active",
        subscriptionProductId: product,
        currentPeriodEnd: new Date(t + LOCAL_PERIOD_DAYS * DAY_MS),
        cancelAtPeriodEnd: false,
        subscriptionUpdatedAt: now,
        trialStartedAt: current.trialStartedAt,
        trialEndsAt: trialNowEnds,
      };
      break;
    case "trialing": {
      const started = inTrial && current.trialStartedAt ? current.trialStartedAt : now;
      const ends = new Date(started.getTime() + TRIAL_DAYS * DAY_MS);
      next = {
        plan: "player",
        planInterval: "month",
        subscriptionId,
        subscriptionStatus: "active",
        subscriptionProductId: product,
        currentPeriodEnd: ends,
        cancelAtPeriodEnd: false,
        subscriptionUpdatedAt: now,
        trialStartedAt: started,
        trialEndsAt: ends,
      };
      break;
    }
    case "expired":
      next = {
        plan: null,
        planInterval: current.planInterval ?? "month",
        subscriptionId,
        subscriptionStatus: "expired",
        subscriptionProductId: product,
        currentPeriodEnd: now,
        cancelAtPeriodEnd: false,
        subscriptionUpdatedAt: now,
        trialStartedAt: current.trialStartedAt,
        trialEndsAt: trialNowEnds,
      };
      break;
    case "on_hold":
      next = {
        plan: current.plan ?? "player",
        planInterval: current.planInterval ?? "month",
        subscriptionId,
        subscriptionStatus: "on_hold",
        subscriptionProductId: product,
        currentPeriodEnd: now,
        cancelAtPeriodEnd: false,
        subscriptionUpdatedAt: now,
        trialStartedAt: current.trialStartedAt,
        trialEndsAt: trialNowEnds,
      };
      break;
  }
  const was = isEntitled(current, now);
  const will = isEntitled(next, now);
  const ended = was && !will && (!current.membershipEndedAt || current.membershipEndedAt.getTime() < t) ? now : current.membershipEndedAt;
  return { ...next, membershipEndedAt: ended };
}

/**
 * The `entitlement:changed` payload of P4 (lib/billing/fanout.ts): the wire Entitlement /api/me sends, plus the write
 * time. `catalog` is the deployment's product catalog (getProductCatalog()).
 */
export function entitlementEvent(
  row: Pick<MembershipRow, "role" | "billingCustomerId"> & MembershipColumns & Pick<EntitlementRecord, "subscriptionSourceAt">,
  catalog: Parameters<typeof summarizeEntitlement>[1],
  now: Date,
  env: Env,
): EntitlementChangedEvent {
  const summary = summarizeEntitlement(row, catalog, now);
  const entitlement = entitlementOf(summary, { role: row.role, billingCustomerId: row.billingCustomerId, now, paywallEnabled: isPaywallEnabled(env) });
  return { v: 1, entitlement, subscriptionUpdatedAt: row.subscriptionUpdatedAt ? row.subscriptionUpdatedAt.toISOString() : null };
}

export interface SetMembershipOptions {
  now?: Date;
  dryRun?: boolean;
  /** The tool's env (default: the shell, then .env.development.local). */
  env?: Record<string, string | undefined>;
  nodeEnv?: string | undefined;
  log?: (line: string) => void;
  /** Test seams: the emit transport (internalFetch's fetch) and Clerk's. */
  emitFetch?: typeof fetch;
  clerkFetch?: typeof fetch;
}

export interface SetMembershipResult {
  email: string;
  status: MembershipStatus;
  host: string;
  applied: boolean;
  entitled: boolean;
  event: EntitlementChangedEvent | null;
  emitted: boolean;
  claims: "synced" | "skipped";
}

function parseStatus(raw: string | undefined): MembershipStatus {
  if (raw && (MEMBERSHIP_STATUSES as readonly string[]).includes(raw)) return raw as MembershipStatus;
  throw new SeedGuardError(`--status must be one of ${MEMBERSHIP_STATUSES.join(", ")}`);
}

const ts = (d: Date | null) => (d ? d.toISOString().replace("Z", "") : null);

export async function setMembership(target: string, statusArg: string, opts: SetMembershipOptions = {}): Promise<SetMembershipResult> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const status = parseStatus(statusArg);
  const env = opts.env ?? resolveToolEnv();
  const now = opts.now ?? new Date();
  const url = env.DIRECT_URL || env.DATABASE_URL;
  const host = await assertSetMembershipAllowed({ appEnv: env.NEXT_PUBLIC_APP_ENV, nodeEnv: opts.nodeEnv ?? process.env.NODE_ENV, databaseUrl: url });
  const { resolvePersonaTarget } = await import("./personas");
  const email = resolvePersonaTarget(target, { ...process.env, ...env });
  log(`[set-membership] target host ${host}; ${email} → ${status}`);

  const { PrismaClient, Prisma } = await import("@repo/db");
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    // The integration suites' synthetic users (…@test.invalid) are not counted (@repo/db/seed/target checkTripwire's rule).
    const [users] = await db.$queryRaw<Array<{ count: bigint }>>`
      SELECT count(*)::bigint AS count FROM users WHERE COALESCE(email, '') NOT LIKE '%@test.invalid'`;
    assertUserTripwire(users?.count ?? -1, MAX_TARGET_USERS);
    const outcome = await db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<MembershipRow[]>(Prisma.sql`
        SELECT id, "referenceId", email, role::text AS role, "googleId", onboarded, "billingCustomerId", plan, "planInterval",
               "subscriptionId", "subscriptionStatus", "subscriptionProductId", "currentPeriodEnd", "cancelAtPeriodEnd",
               "subscriptionUpdatedAt", "subscriptionSourceAt", "trialStartedAt", "trialEndsAt", "membershipEndedAt"
          FROM users WHERE email = ${email} FOR UPDATE`);
      const current = rows[0];
      if (!current) throw new SeedGuardError(`no users row for ${email}; provision the pool first`);
      const next = membershipColumns(status, current, now);
      if (!opts.dryRun) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE users SET plan = ${next.plan}, "planInterval" = ${next.planInterval}, "subscriptionId" = ${next.subscriptionId},
                 "subscriptionStatus" = ${next.subscriptionStatus}, "subscriptionProductId" = ${next.subscriptionProductId},
                 "currentPeriodEnd" = ${ts(next.currentPeriodEnd)}::timestamp, "cancelAtPeriodEnd" = ${next.cancelAtPeriodEnd},
                 "subscriptionUpdatedAt" = ${ts(next.subscriptionUpdatedAt)}::timestamp, "subscriptionSourceAt" = NULL,
                 "trialStartedAt" = ${ts(next.trialStartedAt)}::timestamp, "trialEndsAt" = ${ts(next.trialEndsAt)}::timestamp,
                 "membershipEndedAt" = ${ts(next.membershipEndedAt)}::timestamp, "updatedAt" = now()
           WHERE id = ${current.id}`);
      }
      return { current, next };
    });
    const after = { ...outcome.current, ...outcome.next, subscriptionSourceAt: null };
    const entitled = isEntitled(after, now);
    if (opts.dryRun) {
      log(`[set-membership] dry run: ${JSON.stringify({ ...outcome.next, entitled })}`);
      return { email, status, host, applied: false, entitled, event: null, emitted: false, claims: "skipped" };
    }

    // Clerk claims: development key and a Clerk user only (the persona tool's rule).
    let claims: SetMembershipResult["claims"] = "skipped";
    if (env.CLERK_SECRET_KEY?.startsWith("sk_test_") && after.googleId.startsWith("user_")) {
      const { clerkHttpApi } = await import("../backfill/clerk-onboarded-claims");
      const record: ClaimsRecord = {
        onboarded: after.onboarded,
        role: after.role,
        subscriptionId: after.subscriptionId,
        subscriptionStatus: after.subscriptionStatus,
        cancelAtPeriodEnd: after.cancelAtPeriodEnd,
        currentPeriodEnd: after.currentPeriodEnd,
        trialStartedAt: after.trialStartedAt,
      };
      await clerkHttpApi({ key: env.CLERK_SECRET_KEY, ...(opts.clerkFetch ? { fetchImpl: opts.clerkFetch } : {}) }).mergePublicMetadata(
        after.googleId,
        computeClaims(record, now),
      );
      claims = "synced";
      log("[set-membership] Clerk claims synced");
    } else {
      log("[set-membership] Clerk claims not synced (no development CLERK_SECRET_KEY or not a Clerk user)");
    }

    // entitlement:changed through /internal/emit, kid `web` only.
    // The guard above proved a non-production app, so the catalog is the non-production one (fixture products too).
    const { getProductCatalog } = await import("../../lib/billing/products");
    const event = entitlementEvent(after, getProductCatalog(true), now, env);
    const emitted = await emitAsWeb(after.referenceId, event, env, opts.emitFetch, log);
    log(`[set-membership] ${email} is ${status} (entitled: ${entitled}); entitlement:changed ${emitted ? "emitted" : "not emitted"}`);
    return { email, status, host, applied: true, entitled, event, emitted, claims };
  } finally {
    await db.$disconnect();
  }
}

/**
 * Sends the event the way lib/billing/emit.ts does (the payload validated against CT/socket/user.ts first, then
 * POST /internal/emit through internalFetch, which signs the exact bytes and adds the dedupe key), with this tool's env,
 * and only when the signing kid is `web`. Never throws: false when nothing was sent or the socket refused.
 */
async function emitAsWeb(userRef: string, event: EntitlementChangedEvent, env: Env, fetchImpl: typeof fetch | undefined, log: (line: string) => void): Promise<boolean> {
  const { internalFetch, internalKeyRing } = await import("../../lib/internal/fetch");
  let kid: string | undefined;
  try {
    kid = internalKeyRing(env).signingKid;
  } catch (err) {
    log(`[set-membership] no emit: ${(err as Error).message}`);
    return false;
  }
  if (kid !== "web") {
    log(`[set-membership] no emit: INTERNAL_API_SECRET signs with kid ${kid ?? "none"}; entitlement:changed needs kid web`);
    return false;
  }
  const data = EntitlementChangedEvent.safeParse(event);
  if (!data.success) {
    log("[set-membership] no emit: the entitlement:changed payload does not match CT/socket/user.ts");
    return false;
  }
  try {
    const res = await internalFetch("/internal/emit", {
      body: { v: 1, targets: [{ userRef }], event: "entitlement:changed", data: data.data },
      env,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    await res.arrayBuffer().catch(() => undefined);
    if (!res.ok) log(`[set-membership] the socket refused the emit (HTTP ${res.status})`);
    return res.ok;
  } catch (err) {
    log(`[set-membership] emit failed (${err instanceof Error ? err.name : "unknown"}); an open page sees the change on its next /api/me`);
    return false;
  }
}

function parseArgs(argv: string[]) {
  const out: { user?: string; status?: string; dryRun: boolean } = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--user") out.user = argv[++i];
    else if (a === "--status") out.status = argv[++i];
    else if (a === "--dry-run") out.dryRun = true;
    else throw new SeedGuardError(`unknown argument ${a}`);
  }
  if (!out.user || !out.status) {
    throw new SeedGuardError(`usage: set-membership.ts --user <E2E_POOL_NN|NN|S|pool email> --status ${MEMBERSHIP_STATUSES.join("|")} [--dry-run]`);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = resolveToolEnv();
  const file = devEnvFile();
  const origin = resolveEnvVar("DIRECT_URL", process.env.DIRECT_URL || process.env.DATABASE_URL, file.DIRECT_URL || file.DATABASE_URL).origin;
  console.log(`[set-membership] database URL from ${origin === "file" ? DEV_ENV_FILE : origin}`);
  await setMembership(args.user!, args.status!, { dryRun: args.dryRun, env });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err instanceof SeedGuardError ? `[set-membership] ${err.message}` : err);
    process.exit(1);
  });
}
