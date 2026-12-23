// Account deletion (phase-10 plan §7.1 ME-14, ME-15, INT-P1; §7.3; §7.5 Clerk `user.deleted`; §8.12, D7; §11.3).
// Server-only. The statements, blockers and the step machine are data in @repo/domain/account/deletion-plan (one
// definition the worker's ACCOUNT_PURGE shares); this module runs them against the database:
//
// - getDeletionPreview (ME-14): ONE statement for the modal: the counts (games, Mistake Bank, linked accounts) and the
//   three blockers (a live game, the last admin, a hosted open tournament); the membership facts come from the viewer.
// - deleteAccount (ME-15, Clerk `user.deleted`, admin): ONE transaction. The member's row FOR UPDATE with every
//   pre-flight fact (so two tabs cannot both delete, and a blocker cannot appear between the check and the delete), the
//   confirmation (`source = user`: the username, exact), the blockers (409), then the plan's statements in order: the
//   trial ledger (a deleted member cannot take a second trial), the `account_deletions` outbox row (hashes, the sealed
//   address, the provider ids, the step states), the anonymisation of shared rows ("Deleted player"), the rows that
//   are only theirs, the user row (cascades), the ACCOUNT_PURGE job and one audit row (ids only). After commit, in
//   `after()`: the two web purge steps inline (best effort), the worker kick, the `player:` purge, the server event.
// - runWebPurgeStep (INT-P1, and the inline attempt): `billing_cancel` through the billing interface
//   (lib/billing/providers `cancelNow`: the subscription ends now, no further charge; a lifetime purchase has nothing to
//   cancel, so its step starts `skipped`) and `clerk_delete` through the Clerk seam below. On success it writes that
//   step's state itself (attempts + 1, doneAt) and nulls the secret it used; on failure it writes nothing and throws
//   502 `upstream_unavailable`, and the worker records the attempt and schedules the retry.
//
// Never a real Clerk delete outside a Vercel deployment of APP_ENV dev/production: locally and in tests the Clerk step
// is recorded, not called (orchestrator rule: no Clerk user deletion; the pool users stay).
import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { DeletionPreview, DeletionSource } from "@repo/contracts/http/account";
import type { WebPurgeStep } from "@repo/contracts/internal/account";
import {
  DELETION_TRANSACTION,
  applyStepResult,
  confirmationMatches,
  deletionBlockers,
  initialPurgeSteps,
  isPurgeComplete,
  maskEmail,
  normalisePurgeSteps,
  r2Prefixes,
  type DeletionBlocker,
  type PurgeSteps,
  type StepState,
} from "@repo/domain/account/deletion-plan";
import { sealText } from "@repo/domain/account/seal";
import { Prisma } from "@repo/db";
import { captureAccountServerEvent } from "@/lib/account/telemetry.server";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import { audit } from "@/lib/audit";
import type { Viewer } from "@/lib/auth/viewer";
import { LIFETIME_INTERVAL } from "@/lib/billing/entitlement-rules";
import { meteredBillingProvider } from "@/lib/billing/membership-actions.server";
import { BillingProviderError } from "@/lib/billing/providers/types";
import { HASH_PEPPER_MIN_LENGTH, HashPepperMissingError, HashPepperWeakError, LEDGER_WRITE_SQL, recordedHashes, type LedgerHandle } from "@/lib/billing/trial-ledger";
import { rawDb, type GamesDb } from "@/lib/games/snapshot.server";
import { accountPurgeJobSql, kickAt, runJobSql } from "@/lib/notify/jobs.server";
import { p10WebEnv } from "@/lib/p10/env.server";
import { prisma } from "@/lib/prisma";
import { purgePlayers } from "@/lib/services/profile";
import { suspensionLockSql } from "@/lib/services/admin/users";
import { purgeTournamentCdn, purgeTournamentPages } from "@/lib/data/tournaments";
import { emitPlayerLeft } from "@/lib/realtime/tournament-emit";

/** Subscription statuses with nothing left to cancel (the domain's TERMINAL set). */
const TERMINAL_SUBSCRIPTION = new Set(["cancelled", "expired", "failed"]);
/** The deletion transaction's budget (plan §8.12 2: `SET LOCAL statement_timeout = '25s'`; maxDuration 30). */
export const DELETION_TX_TIMEOUT_MS = 28_000;
/** One inline provider / Clerk call (plan §8.12 3: ≤ 2 × 8 s). */
export const WEB_STEP_TIMEOUT_MS = 8_000;

// ── Hashes ────────────────────────────────────────────────────────────────────────────────────────────────────────
function pepper(): string {
  const value = process.env.HASH_PEPPER;
  if (!value) throw new HashPepperMissingError();
  if (value.length < HASH_PEPPER_MIN_LENGTH) throw new HashPepperWeakError();
  return value;
}

/** `sha256hex(HASH_PEPPER + "\n" + "u:" + referenceId)`: names a deleted member in the outbox and the audit log. */
export function userRefHash(referenceId: string, pepperValue: string = pepper()): string {
  return createHash("sha256").update(`${pepperValue}\nu:${referenceId}`, "utf8").digest("hex");
}

/** A cuid-shaped id for `account_deletions.id` (`Ref`: `c` + 24 base36 characters); it never names the member. */
export function newDeletionId(now: Date): string {
  const time = now.getTime().toString(36).padStart(8, "0").slice(-8);
  let random = "";
  for (const b of randomBytes(16)) random += (b % 36).toString(36);
  return `c${time}${random}`;
}

// ── Pre-flight facts (one statement) ─────────────────────────────────────────────────────────────────────────────
type FactsRow = {
  id: bigint;
  ref: string;
  username: string | null;
  usernameKey: string | null;
  email: string;
  googleId: string;
  role: string;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  subscriptionId: string | null;
  subscriptionStatus: string | null;
  planInterval: string | null;
  billingCustomerId: string | null;
  liveGames: number;
  adminCount: number;
  hostedOpenTournaments: number;
  games: number;
  mistakes: number;
  linkedAccounts: number;
  handles: { provider: string; usernameLower: string; verified: boolean }[] | null;
};

/**
 * Every fact the preview and the deletion read, in ONE statement (`lock`: the member's row FOR UPDATE, inside the
 * deletion transaction). A hosted tournament blocks while it is in the lobby or running (the plan's "upcoming";
 * an ACTIVE one cannot lose its host mid-round either). P12: the host is `tournaments."hostUserId"` (ADM-8b `hostRef`);
 * a tournament without one (legacy rows, arenas created without a featured host) is hosted by its creator.
 */
export function deletionFactsSql(userId: bigint, lock = false): Prisma.Sql {
  return Prisma.sql`SELECT u.id, u."referenceId" AS ref, u.username, u."usernameKey", u.email, u."googleId", u.role::text AS role,
      u."trialStartedAt", u."trialEndsAt", u."subscriptionId", u."subscriptionStatus", u."planInterval", u."billingCustomerId",
      (SELECT count(*)::int FROM games g WHERE g.status = 'IN_PROGRESS'
         AND (g."whitePlayerId" = u.id OR g."blackPlayerId" = u.id)) AS "liveGames",
      (SELECT count(*)::int FROM users a WHERE a.role = 'ADMIN' AND a."isActive") AS "adminCount",
      (SELECT count(*)::int FROM tournaments t
        WHERE (t."hostUserId" = u.id OR (t."hostUserId" IS NULL AND t."createdByUserId" = u.id))
          AND t.status IN ('LOBBY', 'ACTIVE')) AS "hostedOpenTournaments",
      (SELECT count(*)::int FROM game_players gp WHERE gp."userId" = u.id) AS games,
      (SELECT count(*)::int FROM mistakes m WHERE m."userId" = u.id) AS mistakes,
      (SELECT count(*)::int FROM linked_accounts la WHERE la."userId" = u.id) AS "linkedAccounts",
      (SELECT json_agg(json_build_object('provider', lower(la.provider::text), 'usernameLower', la."usernameLower",
                                         'verified', la."verifiedAt" IS NOT NULL))
         FROM linked_accounts la WHERE la."userId" = u.id) AS handles
    FROM users u WHERE u.id = ${userId} ${lock ? Prisma.sql`FOR UPDATE OF u` : Prisma.empty}`;
}

function blockersOf(f: FactsRow): DeletionBlocker[] {
  return deletionBlockers({
    liveGames: f.liveGames,
    role: f.role,
    adminCount: f.adminCount,
    hostedOpenTournaments: f.hostedOpenTournaments,
  });
}

function hasLiveSubscription(f: Pick<FactsRow, "subscriptionId" | "subscriptionStatus">): boolean {
  return !!f.subscriptionId && !TERMINAL_SUBSCRIPTION.has(f.subscriptionStatus ?? "");
}

// ── ME-14 ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** ME-14: what the modal shows. One statement; the membership facts are the viewer's (already loaded). */
export async function getDeletionPreview(db: GamesDb, viewer: Viewer, now: Date): Promise<DeletionPreview> {
  const f = (await db.$queryRaw<FactsRow[]>(deletionFactsSql(viewer.id)))[0];
  if (!f) throw new ApiError("not_found");
  const inTrial = viewer.entitlement.trial.active || (!!f.trialEndsAt && f.trialEndsAt.getTime() > now.getTime() && hasLiveSubscription(f));
  return {
    username: f.username ?? "",
    emailMasked: maskEmail(f.email),
    counts: { games: f.games, mistakes: f.mistakes, linkedAccounts: f.linkedAccounts },
    membership: { active: hasLiveSubscription(f), inTrial, periodEnd: viewer.entitlement.currentPeriodEnd },
    blockers: blockersOf(f),
  };
}

// ── ME-15 / Clerk user.deleted / admin ───────────────────────────────────────────────────────────────────────────
export type DeleteAccountInput = {
  userId: bigint;
  source: DeletionSource;
  /** `source = user`: the typed username (exact). */
  confirm?: string | null;
  now: Date;
  requestId?: string | null;
  after: (task: () => unknown) => void;
  /** Test seam: the transaction runner (default the app's Prisma client). */
  db?: TxRunner;
};

export type DeleteAccountResult = { deleted: true; emailMasked: string; deletionId: string };

/** The part of a Prisma client the deletion uses (the app client or a test client). */
export type TxRunner = {
  $transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>, options?: { maxWait?: number; timeout?: number }): Promise<T>;
};

type Committed = {
  deletionId: string;
  ref: string;
  usernameKey: string | null;
  emailMasked: string;
  games: number;
  hadSubscription: boolean;
  inTrial: boolean;
};

/**
 * Deletes the member (plan §8.12). Returns null when the row is already gone (a Clerk `user.deleted` after a
 * self-deletion, a retried webhook): idempotent. Throws 400 `confirm_mismatch`, 409 with the first blocker.
 */
export async function deleteAccount(input: DeleteAccountInput): Promise<DeleteAccountResult | null> {
  const runner = input.db ?? (prisma as unknown as TxRunner);
  const pepperValue = pepper();
  const keys = p10WebEnv().accountDataKeys;
  // P12: the tournaments whose participation was deleted (slug → participants after) or whose stored names changed.
  const tournamentsLeft = new Map<string, number>();
  const tournamentsChanged = new Set<string>();
  const committed = await runner.$transaction(
    async (client) => {
      const tx = rawDb(client as unknown as Parameters<typeof rawDb>[0]);
      const unsafe = client as unknown as { $executeRawUnsafe(q: string, ...v: unknown[]): Promise<number> };
      await unsafe.$executeRawUnsafe(DELETION_TRANSACTION[0]!.sql!);
      // P12 (verify-2 correctness N1): the same transaction lock every admin suspension change takes first, so a
      // deletion's `last_admin` count and a concurrent suspension never both pass on stale counts.
      await tx.$queryRaw(suspensionLockSql());
      const f = (await tx.$queryRaw<FactsRow[]>(deletionFactsSql(input.userId, true)))[0];
      if (!f) return null;
      if (!confirmationMatches(input.source, input.confirm, f.username)) {
        throw new ApiError("validation_failed", {
          message: "Type your username exactly as shown.",
          details: { reason: "confirm_mismatch" },
        });
      }
      const blockers = input.source === "clerk" ? [] : blockersOf(f);
      if (blockers.length > 0) {
        throw new ApiError("conflict", { message: BLOCKER_MESSAGE[blockers[0]!], details: { reason: blockers[0]!, blockers } });
      }

      const handles: LedgerHandle[] = (f.handles ?? [])
        .filter((h) => h.provider === "chesscom" || h.provider === "lichess")
        .map((h) => ({ provider: h.provider as LedgerHandle["provider"], usernameLower: h.usernameLower, verified: h.verified }));
      const hashes = recordedHashes(f.email, handles, pepperValue);
      const deletionId = newDeletionId(input.now);
      const steps = initialPurgeSteps({
        source: input.source,
        // A lifetime purchase (subscriptionId = its order) bills nothing again: no subscription to cancel.
        subscriptionId: f.planInterval === LIFETIME_INTERVAL ? null : f.subscriptionId,
        subscriptionStatus: f.subscriptionStatus,
        hasLichessToken: false,
        hasEmail: keys.length > 0 && f.email.length > 0,
      });
      const emailEnc = keys.length > 0 ? sealText(f.email, keys) : null;

      for (const statement of DELETION_TRANSACTION.slice(1)) {
        if (statementHook) await statementHook(statement.id);
        switch (statement.id) {
          case "trial_ledger":
            // A member who ever started a trial keeps the ledger row (P4 normally wrote it at the first trial).
            if (f.trialStartedAt) await unsafe.$executeRawUnsafe(LEDGER_WRITE_SQL, hashes.emailHash, hashes.handleHashes, f.trialStartedAt);
            break;
          case "account_deletions":
            await tx.$executeRaw(Prisma.sql`INSERT INTO account_deletions (id, "userRefHash", "emailHash", "clerkUserId",
                "billingCustomerId", "billingSubscriptionId", "lichessTokenEnc", "emailEnc", "r2Prefixes", "posthogDistinctId",
                source, steps, "requestedAt")
              VALUES (${deletionId}, ${userRefHash(f.ref, pepperValue)}, ${hashes.emailHash},
                ${input.source === "clerk" ? null : f.googleId}, ${f.billingCustomerId},
                ${steps.billing_cancel.status === "pending" ? f.subscriptionId : null}, NULL, ${emailEnc},
                ${r2Prefixes(f.ref)}::text[], ${f.ref}, ${input.source}, ${JSON.stringify(steps)}::jsonb, ${input.now})`);
            break;
          case "purge_job":
            await runJobSql(client, accountPurgeJobSql(deletionId, input.now));
            break;
          case "audit_log":
            await audit(client as never, {
              category: "ACCOUNT",
              action: "account.deleted",
              actorKind: input.source === "user" ? "USER" : "SYSTEM",
              actorUserId: null,
              targetType: "user",
              targetId: userRefHash(f.ref, pepperValue),
              requestId: input.requestId ?? null,
              meta: { source: input.source, games: f.games, hadSubscription: hasLiveSubscription(f) },
            });
            break;
          default:
            if (statement.sql === null) throw new Error(`deletion plan statement ${statement.id} has no SQL and no handler`);
            if (statement.returnsSlugs) {
              const rows = await (client as unknown as {
                $queryRawUnsafe<T>(q: string, ...v: unknown[]): Promise<T>;
              }).$queryRawUnsafe<{ slug: string | null; participantCount?: number | null }[]>(statement.sql, input.userId);
              for (const r of rows) {
                if (!r.slug) continue;
                if (statement.returnsSlugs === "left") tournamentsLeft.set(r.slug, Number(r.participantCount ?? 0));
                else tournamentsChanged.add(r.slug);
              }
              break;
            }
            await unsafe.$executeRawUnsafe(statement.sql, input.userId);
        }
      }
      return {
        deletionId,
        ref: f.ref,
        usernameKey: f.usernameKey,
        emailMasked: maskEmail(f.email),
        games: f.games,
        hadSubscription: hasLiveSubscription(f),
        inTrial: !!f.trialEndsAt && f.trialEndsAt.getTime() > input.now.getTime() && hasLiveSubscription(f),
      } satisfies Committed;
    },
    { maxWait: 5_000, timeout: DELETION_TX_TIMEOUT_MS },
  );
  if (!committed) return null;

  // The cached public profile, its OG image and the player API bodies go (the handle is free after 90 days).
  purgePlayers([committed.usernameKey], input.after);
  afterTournamentDeletion(committed.ref, tournamentsLeft, tournamentsChanged, input.now, input.after);
  input.after(async () => {
    for (const step of ["billing_cancel", "clerk_delete"] as const) {
      try {
        await runWebPurgeStep(committed.deletionId, step, { now: input.now });
      } catch (err) {
        // Best effort: the worker's ACCOUNT_PURGE retries it and records the attempt.
        logWarn("account.purge_inline_failed", { step, reason: err instanceof ApiError ? err.code : err instanceof Error ? err.name : "unknown" });
      }
    }
    await kickAt(input.now, "purge").catch(() => undefined);
  });
  input.after(() =>
    captureAccountServerEvent(
      "account_delete_completed",
      { source: input.source, hadSubscription: committed.hadSubscription, inTrial: committed.inTrial, games: Math.min(committed.games, 1_000_000) },
      committed.ref,
    ),
  );
  return { deleted: true, emailMasked: committed.emailMasked, deletionId: committed.deletionId };
}

/**
 * P12 (verify-2 correctness 1, security 1/3): after the commit, the arenas the member was in drop them from the
 * socket's standings mirror (`tournament:player_left`, the event TOU-4b sends) and every changed tournament's cached
 * reads (list, detail and results, standings) are purged. Best effort: the short TTLs cover a purge that failed.
 */
function afterTournamentDeletion(
  ref: string,
  left: ReadonlyMap<string, number>,
  changed: ReadonlySet<string>,
  now: Date,
  after: (task: () => unknown) => void,
): void {
  if (left.size === 0 && changed.size === 0) return;
  const tags = new Set<string>();
  for (const slug of left.keys()) for (const t of purgeTournamentPages(slug, ["list", "detail", "standings"])) tags.add(t);
  for (const slug of changed) for (const t of purgeTournamentPages(slug, ["detail", "standings"])) tags.add(t);
  after(async () => {
    const at = now.getTime();
    for (const [slug, count] of left) await emitPlayerLeft(slug, { playerRef: ref, count, at }).catch(() => false);
    await purgeTournamentCdn([...tags]);
  });
}

export const BLOCKER_MESSAGE: Record<DeletionBlocker, string> = {
  in_game: "Finish or resign your game first.",
  last_admin: "You are the last admin. Make someone else an admin first.",
  hosting_tournament: "You host an upcoming tournament. Cancel it or hand it over first.",
};

function logWarn(message: string, context: Record<string, string>): void {
  try {
    getRouteDeps().log("warn", message, context);
  } catch {
    // Outside a request (a script): nothing to log to.
  }
}

// ── Step-up (ME-15) ──────────────────────────────────────────────────────────────────────────────────────────────
export type ReverificationCheck = () => Promise<boolean>;
let reverificationCheck: ReverificationCheck | null = null;

/** Test seam for Clerk's `has({ reverification: "strict" })`; returns a restore function. */
export function setReverificationCheck(next: ReverificationCheck | null): () => void {
  const previous = reverificationCheck;
  reverificationCheck = next;
  return () => {
    reverificationCheck = previous;
  };
}

/** ME-15's guard: a first-factor (or second, when enrolled) verification in the last 10 minutes, else 403. */
export async function requireRecentVerification(): Promise<void> {
  const fresh = reverificationCheck
    ? await reverificationCheck()
    : await (async () => {
        const { auth } = await import("@clerk/nextjs/server");
        const session = await auth();
        return session.has({ reverification: "strict" });
      })();
  if (!fresh) {
    throw new ApiError("reverification_required", {
      message: "Confirm it's you to delete your account.",
      details: { reverification: "strict" },
    });
  }
}

// ── The statement seam (tests only) ──────────────────────────────────────────────────────────────────────────────
export type DeletionStatementHook = (statementId: string) => Promise<void>;
let statementHook: DeletionStatementHook | null = null;

/**
 * Test seam: runs before each statement of the deletion transaction (by its DELETION_TRANSACTION id), so an int test
 * can interleave another connection's work at an exact point (verify-1 correctness 2). Returns a restore function.
 */
export function setDeletionStatementHook(next: DeletionStatementHook | null): () => void {
  const previous = statementHook;
  statementHook = next;
  return () => {
    statementHook = previous;
  };
}

// ── The Clerk seam ───────────────────────────────────────────────────────────────────────────────────────────────
export type ClerkUserDeleter = (clerkUserId: string) => Promise<void>;
let clerkDeleter: ClerkUserDeleter | null = null;
const recorded: { at: string; deletionId: string }[] = [];

/** Test seam: the Clerk user delete; returns a restore function. */
export function setClerkUserDeleter(next: ClerkUserDeleter | null): () => void {
  const previous = clerkDeleter;
  clerkDeleter = next;
  return () => {
    clerkDeleter = previous;
  };
}

/** The deletions whose Clerk step was recorded instead of called (local and test runs; never a Clerk id). */
export function recordedClerkDeletes(): readonly { at: string; deletionId: string }[] {
  return recorded;
}

/**
 * True only on a Vercel deployment of the dev or production app: the one place a real Clerk delete may happen. A
 * local `next dev`/`next start` (any APP_ENV) and every test build record the step instead, so no pool or shared
 * Clerk user is ever deleted from a workstation.
 */
export function realClerkDeletesAllowed(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const appEnv = env.NEXT_PUBLIC_APP_ENV;
  return env.VERCEL === "1" && (appEnv === "dev" || appEnv === "production");
}

async function deleteClerkUser(clerkUserId: string, deletionId: string, now: Date): Promise<void> {
  if (clerkDeleter) return clerkDeleter(clerkUserId);
  if (!realClerkDeletesAllowed()) {
    recorded.push({ at: now.toISOString(), deletionId });
    if (recorded.length > 100) recorded.shift();
    return;
  }
  const { clerkClient } = await import("@clerk/nextjs/server");
  try {
    await withTimeout((await clerkClient()).users.deleteUser(clerkUserId), WEB_STEP_TIMEOUT_MS);
  } catch (err) {
    // Already gone counts as done (plan §8.12 step table).
    if (err && typeof err === "object" && "status" in err && (err as { status: unknown }).status === 404) return;
    throw err;
  }
}

async function cancelBilling(subscriptionId: string): Promise<"done" | "skipped"> {
  // An unsafe configuration (BillingConfigError) throws here: the step fails and retries, like a missing provider.
  const api = meteredBillingProvider();
  if (!api) {
    // No provider configured: production must not silently keep charging (retry until the owner fixes the config); a
    // local or test run without a provider has nothing to cancel.
    if (process.env.NEXT_PUBLIC_APP_ENV === "production") throw new ApiError("not_configured", { message: "The billing provider is not configured." });
    return "skipped";
  }
  try {
    // Ends the subscription now (no refund); the adapter treats an already-ended one as done.
    await withTimeout(api.cancelNow(subscriptionId), WEB_STEP_TIMEOUT_MS);
  } catch (err) {
    // Unknown at the provider: nothing left that could charge.
    if (err instanceof BillingProviderError && err.kind === "not_found") return "done";
    throw err;
  }
  return "done";
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error("step timed out"), { name: "TimeoutError" })), ms);
    }),
  ]);
}

// ── INT-P1 ───────────────────────────────────────────────────────────────────────────────────────────────────────
type OutboxRow = { steps: PurgeSteps; clerkUserId: string | null; billingSubscriptionId: string | null };

/**
 * One web-side purge step (INT-P1 and the inline attempt after the deletion). Idempotent by the stored state: a step
 * already `done`/`skipped` answers that without a call. Runs under the outbox row's lock (≤ 8 s provider call), so the
 * inline attempt and the worker never both call out for the same step.
 */
export async function runWebPurgeStep(
  deletionId: string,
  step: WebPurgeStep,
  opts: { now: Date; db?: TxRunner },
): Promise<{ status: "done" | "skipped" }> {
  const runner = opts.db ?? (prisma as unknown as TxRunner);
  return runner.$transaction(
    async (client) => {
      const tx = rawDb(client as unknown as Parameters<typeof rawDb>[0]);
      const row = (
        await tx.$queryRaw<OutboxRow[]>(Prisma.sql`SELECT steps, "clerkUserId", "billingSubscriptionId" FROM account_deletions
          WHERE id = ${deletionId} FOR UPDATE`)
      )[0];
      if (!row) throw new ApiError("not_found", { message: "No such deletion." });
      // A deletion opened before the billing provider move: its retired `<provider>_cancel` key reads as billing_cancel
      // (settled → settled; else pending, run against the new columns: nothing to cancel there → skipped).
      const stored = normalisePurgeSteps(row.steps);
      const prev: StepState | undefined = stored[step];
      if (!prev) throw new ApiError("not_found", { message: "No such step." });
      if (prev.status === "done" || prev.status === "skipped") return { status: prev.status };

      let outcome: "done" | "skipped";
      try {
        if (step === "clerk_delete") {
          if (!row.clerkUserId) outcome = "skipped";
          else {
            await deleteClerkUser(row.clerkUserId, deletionId, opts.now);
            outcome = "done";
          }
        } else {
          outcome = row.billingSubscriptionId ? await cancelBilling(row.billingSubscriptionId) : "skipped";
        }
      } catch (err) {
        if (err instanceof ApiError && err.code === "not_configured") {
          throw new ApiError("upstream_unavailable", { message: "The step could not run.", details: { kind: "error" } });
        }
        throw new ApiError("upstream_unavailable", {
          message: "The provider did not answer.",
          details: { kind: err instanceof Error && /timeout/i.test(err.name) ? "timeout" : "error" },
        });
      }
      const next = applyStepResult(prev, { ok: true, skipped: outcome === "skipped" }, opts.now).state;
      const steps: PurgeSteps = { ...stored, [step]: next };
      const complete = isPurgeComplete(steps);
      await tx.$executeRaw(Prisma.sql`UPDATE account_deletions
          SET steps = jsonb_set(steps, ${[step]}::text[], ${JSON.stringify(next)}::jsonb),
              "clerkUserId" = CASE WHEN ${step}::text = 'clerk_delete' THEN NULL ELSE "clerkUserId" END,
              "billingSubscriptionId" = CASE WHEN ${step}::text = 'billing_cancel' THEN NULL ELSE "billingSubscriptionId" END,
              "completedAt" = CASE WHEN ${complete}::boolean AND "completedAt" IS NULL THEN ${opts.now} ELSE "completedAt" END
        WHERE id = ${deletionId}`);
      return { status: outcome };
    },
    { maxWait: 5_000, timeout: 25_000 },
  );
}

// ── DEV-5 ────────────────────────────────────────────────────────────────────────────────────────────────────────
type LatestRow = {
  id: string;
  source: string;
  userRefHash: string;
  emailHash: string;
  steps: PurgeSteps;
  requestedAt: Date;
  completedAt: Date | null;
};

/** DEV-5: the newest deletion (hashes and step states only, never an address or a Clerk id). */
export async function latestDeletion(db: GamesDb): Promise<LatestRow | null> {
  const rows = await db.$queryRaw<LatestRow[]>(Prisma.sql`SELECT id, source, "userRefHash", "emailHash", steps, "requestedAt", "completedAt"
    FROM account_deletions ORDER BY "requestedAt" DESC, id DESC LIMIT 1`);
  return rows[0] ?? null;
}
