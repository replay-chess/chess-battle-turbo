// Account deletion as data (phase-10 plan §8.12, D7): the pre-flight blockers, the confirmation rule, the masked
// email, the ordered statements of the one deletion transaction, and the ACCOUNT_PURGE step machine the worker runs
// afterwards (every retry is a future-dated job row, never a sleep). Pure: the web's `account-deletion` service runs
// the transaction plan and the worker's purge job applies `applyStepResult`; both read the same definitions.
//
// Provider-neutral step names: `billing_cancel` and `billing_customer_delete` (CT/internal/account.ts WEB_PURGE_STEPS).
// A deletion opened before the billing provider move may carry the previous provider's `<provider>_cancel` key instead:
// `normalisePurgeSteps` reads it. A subscription the current provider does not hold (a retired provider's, security
// review H1) ends `billing_cancel` in its own status, `retired_provider`: settled for the machine (never retried), but
// the deletion stays open (never `completedAt`) until the owner cancels it at the old provider and marks the step done.
// Imported by path (`@repo/domain/account/deletion-plan`). Pure, no `server-only` guard.

export type DeletionSource = "user" | "clerk" | "admin";
export type DeletionBlocker = "in_game" | "last_admin" | "hosting_tournament";

/**
 * The purge steps in execution order. `billing_cancel`, `billing_customer_delete` and `clerk_delete` run on the web
 * (INT-P1). `billing_customer_delete` (security review M5) deletes and anonymises the billing provider's customer after
 * the cancel, so the address is free for a later account (the provider keeps the email unique per organization).
 */
export const PURGE_STEPS = [
  "billing_cancel",
  "billing_customer_delete",
  "clerk_delete",
  "lichess_revoke",
  "r2_delete",
  "posthog_delete",
  "confirmation_email",
] as const;
export type PurgeStep = (typeof PURGE_STEPS)[number];
/** `retired_provider`: `billing_cancel` only (H1): the subscription belongs to a retired billing provider; owner action. */
export type StepStatus = "pending" | "done" | "skipped" | "failed" | "retired_provider";

export interface StepState {
  status: StepStatus;
  attempts: number;
  lastError: string | null;
  doneAt: string | null;
}
export type PurgeSteps = Record<PurgeStep, StepState>;

/** A step failing this many times is fatal (Sentry `fatal`; for `billing_cancel` the member could still be charged). */
export const PURGE_MAX_ATTEMPTS = 10;
/** Back-off of a failed step's next attempt: 1 min, 5 min, 30 min, 2 h, then 6 h. */
export const PURGE_BACKOFF_SEC = [60, 300, 1800, 7200, 21600] as const;

/** Subscription statuses with nothing left to cancel. */
const TERMINAL = new Set(["cancelled", "expired", "failed"]);

// ── Pre-flight ───────────────────────────────────────────────────────────────────────────────────────────────────
export interface PreflightFacts {
  /** Games IN_PROGRESS where the user is white or black. */
  liveGames: number;
  role: string;
  /** count(users WHERE role = ADMIN AND isActive). */
  adminCount: number;
  /** Tournaments the user created that are in the lobby or scheduled. */
  hostedOpenTournaments: number;
}

/** The blockers in the order the modal lists them (409 `in_game` → `last_admin` → `hosting_tournament`). */
export function deletionBlockers(f: PreflightFacts): DeletionBlocker[] {
  const out: DeletionBlocker[] = [];
  if (f.liveGames > 0) out.push("in_game");
  if (f.role === "ADMIN" && f.adminCount <= 1) out.push("last_admin");
  if (f.hostedOpenTournaments > 0) out.push("hosting_tournament");
  return out;
}

/** `source = user` must type the username exactly (case included); other sources need no confirmation. */
export function confirmationMatches(source: DeletionSource, confirm: string | null | undefined, username: string | null): boolean {
  if (source !== "user") return true;
  return typeof confirm === "string" && username !== null && confirm === username;
}

/** "r••••@gmail.com": the first character of the local part and the domain (the modal and the success toast). */
export function maskEmail(email: string | null | undefined): string {
  if (!email) return "";
  const at = email.lastIndexOf("@");
  if (at <= 0) return "••••";
  const local = email.slice(0, at);
  return `${Array.from(local)[0]}••••${email.slice(at)}`;
}

// ── Initial steps ────────────────────────────────────────────────────────────────────────────────────────────────
export interface StepFacts {
  source: DeletionSource;
  subscriptionId: string | null;
  subscriptionStatus: string | null;
  /** The App Store or Google Play bills the subscription: there is nothing we can cancel. */
  storeManaged?: boolean;
  /** The member's row holds a billing provider customer (deleted by `billing_customer_delete`). */
  hasBillingCustomer: boolean;
  /** A third-party token to revoke (P4 keeps none today, so this is false and the step is skipped). */
  hasLichessToken: boolean;
  /** An address to send the confirmation to. */
  hasEmail: boolean;
}

function step(status: StepStatus): StepState {
  return { status, attempts: 0, lastError: null, doneAt: null };
}

/**
 * §8.12 2b: `clerk` skips `clerk_delete` (Clerk already deleted the user); no live subscription skips the cancel; no
 * billing customer skips its delete (a lifetime buyer has nothing to cancel but still has a customer to delete). A
 * subscription the App Store or Google Play bills is never cancelled here: only the buyer can, and the apps say so first.
 */
export function initialPurgeSteps(f: StepFacts): PurgeSteps {
  const liveSubscription = !!f.subscriptionId && !f.storeManaged && !TERMINAL.has(f.subscriptionStatus ?? "");
  return {
    billing_cancel: step(liveSubscription ? "pending" : "skipped"),
    billing_customer_delete: step(f.hasBillingCustomer ? "pending" : "skipped"),
    clerk_delete: step(f.source === "clerk" ? "skipped" : "pending"),
    lichess_revoke: step(f.hasLichessToken ? "pending" : "skipped"),
    r2_delete: step("pending"),
    posthog_delete: step("pending"),
    confirmation_email: step(f.hasEmail ? "pending" : "skipped"),
  };
}

/** The R2 prefixes the `r2_delete` step lists and deletes. */
export function r2Prefixes(userRef: string): string[] {
  return [`avatars/${userRef}/`, `exports/${userRef}/`];
}

// ── Step machine ─────────────────────────────────────────────────────────────────────────────────────────────────
export type StepResult = { ok: true; skipped?: boolean } | { ok: false; error: string };

export interface StepTransition {
  state: StepState;
  /** When to try again (a future-dated job row), or null when the step is settled. */
  retryAt: Date | null;
  /** The step failed `PURGE_MAX_ATTEMPTS` times: raise a fatal error with the deletion id and stop retrying. */
  fatal: boolean;
}

/** Applies one attempt's result to a step (each written with its own `jsonb_set`). */
export function applyStepResult(prev: StepState, result: StepResult, now: Date): StepTransition {
  const attempts = prev.attempts + 1;
  if (result.ok) {
    return {
      state: { status: result.skipped ? "skipped" : "done", attempts, lastError: null, doneAt: now.toISOString() },
      retryAt: null,
      fatal: false,
    };
  }
  const lastError = result.error.slice(0, 500);
  if (attempts >= PURGE_MAX_ATTEMPTS) {
    return { state: { status: "failed", attempts, lastError, doneAt: null }, retryAt: null, fatal: true };
  }
  const backoff = PURGE_BACKOFF_SEC[Math.min(attempts - 1, PURGE_BACKOFF_SEC.length - 1)]!;
  return {
    state: { status: "pending", attempts, lastError, doneAt: null },
    retryAt: new Date(now.getTime() + backoff * 1000),
    fatal: false,
  };
}

/** The next step to run (in order), or null when every step is settled. */
export function nextPurgeStep(steps: PurgeSteps): PurgeStep | null {
  return PURGE_STEPS.find((s) => steps[s].status === "pending") ?? null;
}

const STEP_STATUSES: ReadonlySet<string> = new Set<StepStatus>(["pending", "done", "skipped", "failed", "retired_provider"]);

/** A stored step status this build knows (the worker's read-back uses it too). */
export function isStepStatus(v: unknown): v is StepStatus {
  return typeof v === "string" && STEP_STATUSES.has(v);
}

/** One stored step state, or null when it is missing or malformed. */
export function purgeStepStateOf(v: unknown): StepState | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Partial<StepState>;
  if (!isStepStatus(s.status)) return null;
  return {
    status: s.status,
    attempts: typeof s.attempts === "number" ? s.attempts : 0,
    lastError: typeof s.lastError === "string" ? s.lastError : null,
    doneAt: typeof s.doneAt === "string" ? s.doneAt : null,
  };
}

/**
 * A retired step key: the cancel step of the payment provider used before the billing provider move
 * (`<provider>_cancel`). Any `*_cancel` key that is not a current step.
 */
export function isRetiredCancelKey(key: string): boolean {
  return key.endsWith("_cancel") && !(PURGE_STEPS as readonly string[]).includes(key);
}

/**
 * The stored `steps` JSON with every PURGE_STEPS key present (a missing or malformed one reads as pending). A deletion
 * opened before the billing provider move has no `billing_cancel`: its retired `<provider>_cancel` state counts when it
 * is settled (done / skipped: nothing left to cancel); otherwise `billing_cancel` is pending, and runs against the
 * new columns (`billingSubscriptionId`, NULL on such a row → skipped: the old provider's subscription is not ours to reach).
 */
export function normalisePurgeSteps(raw: unknown): PurgeSteps {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out = {} as PurgeSteps;
  for (const s of PURGE_STEPS) out[s] = purgeStepStateOf(o[s]) ?? step("pending");
  if (purgeStepStateOf(o.billing_cancel) === null) {
    for (const [key, value] of Object.entries(o)) {
      const retired = isRetiredCancelKey(key) ? purgeStepStateOf(value) : null;
      if (retired && (retired.status === "done" || retired.status === "skipped")) {
        out.billing_cancel = retired;
        break;
      }
    }
  }
  return out;
}

/** `completedAt` is set when every step is `done` or `skipped` (`failed` and `retired_provider` keep it open). */
export function isPurgeComplete(steps: PurgeSteps): boolean {
  return PURGE_STEPS.every((s) => steps[s].status === "done" || steps[s].status === "skipped");
}

// ── The transaction plan (§8.12 step 2) ──────────────────────────────────────────────────────────────────────────
export interface PlannedStatement {
  id: string;
  /**
   * a: ledger, b: outbox row, c: anonymise shared rows, d: delete own rows (and, after the open participations, the
   * P12 tournament rows the deletion keeps), e: delete the user, f: job, g: audit.
   */
  phase: "a" | "b" | "c" | "d" | "e" | "f" | "g";
  /** SQL with `$1` = users.id; null where the service builds the statement from its own values (a, b, f, g). */
  sql: string | null;
  /** Statements that need a table that may not exist in an older schema; the service skips them then. */
  optionalTable?: string;
  /**
   * P12: the statement RETURNs the `slug` of every tournament it changed; the service collects them and, after the
   * commit, tells the socket (`tournament:player_left`) and purges those tournaments' cached reads.
   */
  returnsSlugs?: "left" | "changed";
}

export const DELETED_PLAYER_NAME = "Deleted player";
/** `initialsOf(DELETED_PLAYER_NAME)` (P12 dto), written into the frozen standings row of a deleted member. */
export const DELETED_PLAYER_INITIALS = "DP";

/**
 * The ordered statements of the deletion transaction (`SET LOCAL statement_timeout = '25s'` first). Phases c-e are
 * fixed SQL; the service supplies a, b, f and g with its own parameters (hashes, sealed email, the purge job, the
 * audit row) at the marked positions.
 */
export const DELETION_TRANSACTION: readonly PlannedStatement[] = [
  { id: "statement_timeout", phase: "a", sql: "SET LOCAL statement_timeout = '25s'" },
  { id: "trial_ledger", phase: "a", sql: null },
  { id: "account_deletions", phase: "b", sql: null },
  {
    id: "games_white_name",
    phase: "c",
    sql: `UPDATE games SET "whiteName" = '${DELETED_PLAYER_NAME}', "whiteRating" = NULL WHERE "whitePlayerId" = $1`,
  },
  {
    id: "games_black_name",
    phase: "c",
    sql: `UPDATE games SET "blackName" = '${DELETED_PLAYER_NAME}', "blackRating" = NULL WHERE "blackPlayerId" = $1`,
  },
  {
    id: "game_players_opponent_name",
    phase: "c",
    sql:
      // game_players."opponentUserId" has no FK (P10-WP0-SCHEMA): nulled here, not by a cascade.
      `UPDATE game_players SET "opponentName" = '${DELETED_PLAYER_NAME}', "opponentRating" = NULL, "opponentUserId" = NULL ` +
      `WHERE "gameId" IN (SELECT "gameId" FROM game_players WHERE "userId" = $1) AND "userId" <> $1`,
  },
  {
    id: "reports_unlink_resolved",
    phase: "c",
    sql: `UPDATE reports SET "reportedUserId" = NULL WHERE "reportedUserId" = $1 AND status <> 'OPEN'`,
  },
  { id: "reports_delete_open", phase: "c", sql: `DELETE FROM reports WHERE "reportedUserId" = $1 AND status = 'OPEN'` },
  {
    id: "consent_records_unlink",
    phase: "c",
    sql: `UPDATE consent_records SET "userId" = NULL WHERE "userId" = $1`,
    optionalTable: "consent_records",
  },
  {
    id: "games_only_theirs",
    phase: "d",
    sql:
      `DELETE FROM games g WHERE g.id IN (SELECT gp."gameId" FROM game_players gp WHERE gp."userId" = $1) ` +
      `AND NOT EXISTS (SELECT 1 FROM game_players o WHERE o."gameId" = g.id AND o."userId" <> $1) ` +
      `AND (g."whitePlayerId" IS NULL OR g."whitePlayerId" = $1) AND (g."blackPlayerId" IS NULL OR g."blackPlayerId" = $1)`,
  },
  { id: "shares", phase: "d", sql: `DELETE FROM shares WHERE "ownerId" = $1` },
  // App Store and Google Play purchases stay as billing records without the member, and are released: the buyer still owns
  // them at the store, so an account that presents one later may use it. The service adds the member's store token.
  { id: "store_purchases_release", phase: "d", sql: null },
  {
    id: "open_participations_count",
    phase: "d",
    sql:
      // P12 (verify-2 correctness 1): the participations deleted next leave their arenas' counter (the cap, the start
      // minimum and every list read it). An UPDATE locks each tournament row before its participant row is deleted,
      // the same order as join and leave (join.ts), so a concurrent join waits instead of deadlocking.
      `UPDATE tournaments t SET "participantCount" = GREATEST(0, t."participantCount" - 1), "updatedAt" = (now() AT TIME ZONE 'UTC') ` +
      `FROM tournament_participants tp WHERE tp."tournamentId" = t.id AND tp."userId" = $1 ` +
      `AND t.status IN ('LOBBY', 'ACTIVE') RETURNING t.slug, t."participantCount"`,
    returnsSlugs: "left",
  },
  {
    id: "open_participations",
    phase: "d",
    sql:
      `DELETE FROM tournament_participants tp USING tournaments t WHERE tp."tournamentId" = t.id AND tp."userId" = $1 ` +
      // TournamentStatus has LOBBY | ACTIVE | COMPLETED | CANCELLED (the plan's 'IN_PROGRESS' is not a value).
      `AND t.status IN ('LOBBY', 'ACTIVE')`,
  },
  // P12 (verify-1 correctness 2): the two statements below run AFTER the open participations are deleted. Between
  // phase c and phase d the deletion held no lock a finalize (INT-11b) waits for, so an arena finalized in that gap
  // was handled by neither (its frozen row and name snapshot kept the member). Now: an arena finalized before
  // `open_participations_count` is COMPLETED when these run, so they anonymise it; one whose finalize waits for that
  // UPDATE's row lock (or re-checks the row after it) freezes after this commit, without the deleted participation.
  // Same lock order as before (games, then tournaments), so no new cycle with P2's finish clause.
  {
    id: "finished_participants_name",
    phase: "d",
    sql:
      // P12 (verify-2 security 3): every participation the deletion keeps (COMPLETED and CANCELLED; LOBBY and ACTIVE are
      // deleted below) loses its name snapshot, so a cancelled arena never shows the account's name afterwards.
      `UPDATE tournament_participants tp SET "displayName" = '${DELETED_PLAYER_NAME}' FROM tournaments t ` +
      `WHERE tp."tournamentId" = t.id AND tp."userId" = $1 AND t.status NOT IN ('LOBBY', 'ACTIVE') RETURNING t.slug`,
    returnsSlugs: "changed",
  },
  {
    id: "final_standings_rows",
    phase: "d",
    sql:
      // P12 (verify-2 security 1): the frozen results document (FinalStandingsV1) of every finalized arena the member
      // played keeps rank, score and counts, but their row becomes the deleted person (no ref, no handle, no rating).
      // Driven by the member's own participations (tournament_participants_userId_idx), never a scan of tournaments.
      `UPDATE tournaments t SET "finalStandings" = jsonb_set(t."finalStandings", '{rows}', (` +
      `SELECT jsonb_agg(CASE WHEN e.r->>'userRef' = u."referenceId" THEN e.r || jsonb_build_object('userRef', NULL, ` +
      `'username', NULL, 'displayName', '${DELETED_PLAYER_NAME}', 'initials', '${DELETED_PLAYER_INITIALS}', 'rating', NULL) ` +
      `ELSE e.r END ORDER BY e.ord) FROM jsonb_array_elements(t."finalStandings"->'rows') WITH ORDINALITY AS e(r, ord))) ` +
      `FROM users u WHERE u.id = $1 AND t."finalStandings" IS NOT NULL ` +
      `AND t.id IN (SELECT tp."tournamentId" FROM tournament_participants tp WHERE tp."userId" = $1) ` +
      `AND jsonb_typeof(t."finalStandings"->'rows') = 'array' ` +
      `AND t."finalStandings"->'rows' @> jsonb_build_array(jsonb_build_object('userRef', u."referenceId")) RETURNING t.slug`,
    returnsSlugs: "changed",
  },
  {
    id: "queued_jobs",
    phase: "d",
    // JobStatus has no WAITING (the plan's name): a queued row is QUEUED; a RUNNING one finishes and finds no user.
    sql: `DELETE FROM jobs WHERE "userId" = $1 AND status = 'QUEUED' AND kind <> 'ACCOUNT_PURGE'`,
  },
  { id: "user", phase: "e", sql: `DELETE FROM users WHERE id = $1` },
  { id: "purge_job", phase: "f", sql: null },
  { id: "audit_log", phase: "g", sql: null },
];

/** `jobs.dedupeKey` of the purge job. */
export function purgeJobDedupeKey(deletionId: string): string {
  return `purge:${deletionId}`;
}
