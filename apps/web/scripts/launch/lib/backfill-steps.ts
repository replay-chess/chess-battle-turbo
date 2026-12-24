/**
 * The launch backfill registry (phase-13 plan §6.5, D14, D20; interface check N14, N39, AD-4; P13-D2).
 *
 * One entry per id of `BACKFILL_STEP_IDS` (lib/variant.ts), in the plan's order. Each entry knows:
 *   - the existing scripts that do the work (dry-run and apply arguments, and the extra arguments the production window
 *     needs), run by backfill-all.ts as child processes with DATABASE_URL = DIRECT_URL = the target;
 *   - `count`: how many rows the step would touch now (its own read-only SQL, printed before every step);
 *   - `verify`: the plan's verification, checked against the database after the step (must hold before the next one);
 *   - `windowReadiness`: whether every script of the step accepts a production host listed in BACKFILL_ALLOWED_HOSTS
 *     (found while building rehearsal 0; a blocked step stops a non-loopback run before anything is written);
 *   - `outsideParty`: the outside system the step calls, and what stands in for it locally (the upstream mock, the
 *     PostHog sink, a directory for R2) or `none` (the step is not run on loopback and the owner runs it in the window).
 *
 * AD-4: `tournaments` (P12's B7) is taken only when the selected variant lists it AND its script exists; under
 * `early` / `launch-a` it is reported `not-in-variant`. After the P12 merge `full` runs it with no edit here.
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { CHESSCOM_USERNAME_RE } from "@repo/contracts/http/p04-plain";
import { BACKFILL_STEP_IDS, REPO_ROOT, type BackfillStepId, type LaunchVariant } from "./variant";
import { openDb, rows, scalarInt, type DbTarget } from "./db-target";
import { isLocalBillingEnv } from "./billing-reconcile";
import { WINDOW_CONSENT_FLAG } from "./guard";
import { reconcileGate } from "./reconcile-gate";

type Db = ReturnType<typeof openDb>;
type Env = Record<string, string | undefined>;

export interface StepContext {
  variant: LaunchVariant;
  target: DbTarget;
  /** True when the target is not loopback (stage B, the production window). */
  window: boolean;
  env: Env;
  /** Local stand-in for R2 (explanations-to-r2 `--store=dir:`), outside the repo. */
  r2Dir: string | null;
  /** The chess-accuracy sign-off name for the lesson build (`--reviewed-by`). */
  lessonsReviewedBy: string | null;
  /** The deployed web's health URL (lessons `--publish` on a non-loopback database). */
  healthUrl: string | null;
  /**
   * Origin of the deployment that serves the target database (INT-R `/api/internal/revalidate`): the catalogue steps purge
   * their cache tags there (plan §9.3; P13-K defect D-K3). null = no purge (the runbook's explicit `catalog-version` purge).
   */
  revalidateUrl?: string | null;
}

/** `--revalidate-url=<origin>` for the P8 content scripts when the run has one. */
function revalidateArgs(ctx: StepContext): string[] {
  return ctx.revalidateUrl ? [`--revalidate-url=${ctx.revalidateUrl}`] : [];
}

export interface StepCommand {
  /** "web" = apps/web, "db" = packages/db. */
  cwd: "web" | "db";
  script: string;
  dry: string[];
  apply: string[];
  /** Extra env for the child (names → values decided here, never secrets). */
  env?: Record<string, string>;
  /** Re-run after the apply as part of the verification (its exit code must be 0). */
  verifyArgs?: string[];
}

export type Availability = { ok: true } | { ok: false; status: "not-in-variant" | "missing-script" | "outside-party" | "needs-option"; reason: string };

export interface Verification {
  ok: boolean;
  detail: Record<string, number>;
  /** Shown when not ok. */
  reason?: string;
}

export interface BackfillStep {
  id: BackfillStepId;
  /** Plan §6.5 step number. */
  order: number;
  /** Plan ids (B-L1, B1 + B2, …). */
  ref: string;
  title: string;
  phase: "window" | "after-open";
  outsideParty?: { name: string; local: "mock" | "sink" | "dir" | "none" };
  /** null = ready; otherwise why the script refuses a listed production host (request filed with the hand-back). */
  windowBlocked: string | null;
  laterPhase?: "P12";
  commands(ctx: StepContext): StepCommand[];
  available?(ctx: StepContext): Availability;
  count(db: Db, ctx: StepContext): Promise<Record<string, number>>;
  verify(db: Db, ctx: StepContext): Promise<Verification>;
}

const WEB_DIR = path.join(REPO_ROOT, "apps/web");
export const SYSTEM_CODES_SQL = `('CHESS_BOT_001', 'DEMO_PLAYER_001')`;

async function has(db: Db, table: string, column?: string): Promise<boolean> {
  if (!column) return (await scalarInt(db, `SELECT count(*)::int FROM pg_tables WHERE schemaname = 'public' AND tablename = $1`, table)) > 0;
  return (await scalarInt(db, `SELECT count(*)::int FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`, table, column)) > 0;
}

function ok(detail: Record<string, number>, cond: boolean, reason?: string): Verification {
  return cond ? { ok: true, detail } : { ok: false, detail, reason };
}

/** content/lessons/*.json (the lesson sources J7 builds). */
export function lessonFiles(root: string = REPO_ROOT): number {
  const dir = path.join(root, "apps/web/content/lessons");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).length : 0;
}

// ── the registry ─────────────────────────────────────────────────────────────────────────────────────────────────

export const BACKFILL_STEPS: readonly BackfillStep[] = [
  {
    id: "system-users",
    order: 1,
    ref: "B-L1",
    title: "system users: system: prefix, demo account inactive",
    phase: "window",
    windowBlocked: null,
    commands: () => [{ cwd: "web", script: "scripts/launch/system-users.ts", dry: [], apply: ["--apply"] }],
    async count(db) {
      return {
        rows: await scalarInt(db, `SELECT count(*)::int FROM users WHERE code IN ${SYSTEM_CODES_SQL} AND ("googleId" NOT LIKE 'system:%' OR (code = 'DEMO_PLAYER_001' AND "isActive"))`),
      };
    },
    async verify(db) {
      const { systemUsersState, verified } = await import("../system-users");
      const s = await systemUsersState(db);
      return ok({ present: s.present, notPrefixed: s.notPrefixed, activeDemo: s.activeDemo }, verified(s), "a system user is missing, unprefixed, or the demo account is active");
    },
  },
  {
    id: "play-columns",
    order: 2,
    ref: "B1 + B2",
    title: "play columns and game_players from legacy gameData",
    phase: "window",
    // Ready since INTEGRATE-2 applied P13-D2's patch: the script accepts a host listed in BACKFILL_ALLOWED_HOSTS.
    windowBlocked: null,
    commands: () => [{ cwd: "web", script: "scripts/backfill-play-columns.ts", dry: [], apply: ["--apply"], verifyArgs: ["--verify"] }],
    async count(db) {
      if (!(await has(db, "games", "mode"))) return { gamesWithoutMode: -1 };
      return { gamesWithoutMode: await scalarInt(db, `SELECT count(*)::int FROM games WHERE mode IS NULL`) };
    },
    async verify(db) {
      const [c] = await rows<{ expected: number; actual: number; nulls: number }>(
        db,
        `SELECT (SELECT (count("whitePlayerId") + count("blackPlayerId"))::int FROM games
                  WHERE status = 'COMPLETED' AND mode IS NOT NULL AND NOT (COALESCE(meta, '{}'::jsonb) ? 'colorUnknown')) AS expected,
                (SELECT count(*)::int FROM game_players p JOIN games g ON g.id = p."gameId" WHERE g.status = 'COMPLETED') AS actual,
                (SELECT count(*)::int FROM games WHERE mode IS NULL) AS nulls`,
      );
      const colorUnknown = await scalarInt(db, `SELECT count(*)::int FROM games WHERE COALESCE(meta, '{}'::jsonb) ? 'colorUnknown'`);
      const truncated = await scalarInt(db, `SELECT count(*)::int FROM games WHERE COALESCE(meta, '{}'::jsonb) ? 'backfillTruncated'`);
      return ok({ expectedPlayers: c!.expected, gamePlayers: c!.actual, modeNull: c!.nulls, colorUnknown, truncated }, c!.nulls === 0 && c!.expected === c!.actual, "games without mode, or game_players ≠ completed games × member sides with a known colour");
    },
  },
  {
    id: "onboarding",
    order: 3,
    ref: "B6",
    title: "onboarding step of onboarded users",
    phase: "window",
    windowBlocked: null,
    commands: () => [{ cwd: "web", script: "scripts/backfill/onboarding.ts", dry: [], apply: ["--apply"] }],
    async count(db) {
      return { users: await scalarInt(db, `SELECT count(*)::int FROM users WHERE "onboardingStep" = 'WELCOME' AND onboarded`) };
    },
    async verify(db) {
      const n = await scalarInt(db, `SELECT count(*)::int FROM users WHERE "onboardingStep" = 'WELCOME' AND onboarded`);
      return ok({ left: n }, n === 0, "onboarded users still at WELCOME");
    },
  },
  {
    id: "trial-ledger",
    order: 4,
    ref: "B9",
    title: "trial ledger rows for used trials (HASH_PEPPER of the target)",
    phase: "window",
    windowBlocked: null,
    commands: () => [{ cwd: "web", script: "scripts/backfill/trial-ledger.ts", dry: [], apply: ["--apply"] }],
    available: (ctx) => (ctx.env.HASH_PEPPER ? { ok: true } : { ok: false, status: "needs-option", reason: "HASH_PEPPER is not set (the target environment's pepper; never printed)" }),
    async count(db, ctx) {
      return trialLedgerMissing(db, ctx.env.HASH_PEPPER);
    },
    async verify(db, ctx) {
      const r = await trialLedgerMissing(db, ctx.env.HASH_PEPPER);
      return ok(r, r.missing === 0, "a user with a used trial has no ledger row for its e-mail hash");
    },
  },
  {
    id: "linked-accounts",
    order: 5,
    ref: "B5",
    title: "CHESSCOM links from chess_com_profiles (no imports queued in the window)",
    phase: "window",
    windowBlocked: null,
    commands: () => [{ cwd: "web", script: "scripts/backfill/linked-accounts.ts", dry: [], apply: ["--apply"] }],
    async count(db) {
      const r = await profileLinks(db);
      return { profiles: r.profiles, toLink: r.unlinkedValid, invalidHandles: r.invalid };
    },
    async verify(db) {
      const r = await profileLinks(db);
      return ok({ profiles: r.profiles, links: r.links, invalidHandles: r.invalid, unlinkedValid: r.unlinkedValid }, r.unlinkedValid === 0 && r.links + r.invalid === r.profiles, "a profile with a valid handle has no CHESSCOM link");
    },
  },
  {
    id: "opening-epd",
    order: 6,
    ref: "—",
    title: "openings.epd",
    phase: "window",
    // Ready since INTEGRATE-2 applied P13-D2's patch: resolveLaunchTarget accepts a host listed in BACKFILL_ALLOWED_HOSTS.
    windowBlocked: null,
    commands: () => [{ cwd: "db", script: "scripts/backfill/opening-epd.ts", dry: [], apply: ["--apply"] }],
    async count(db) {
      return { epdNull: await scalarInt(db, `SELECT count(*)::int FROM openings WHERE epd IS NULL`) };
    },
    async verify(db) {
      const { epdForOpening } = await import("../../../../../packages/db/scripts/backfill/opening-epd");
      const nulls = await rows<{ pgn: string; fen: string }>(db, `SELECT pgn, fen FROM openings WHERE epd IS NULL`);
      const unmappable = nulls.filter((o) => !epdForOpening(o.pgn, o.fen).ok).length;
      return ok({ epdNull: nulls.length, unmappable }, nulls.length === unmappable, "an opening whose epd can be computed is still NULL");
    },
  },
  {
    id: "catalog-keys",
    order: 7,
    ref: "B3",
    title: "catalogue slugs and mainlines",
    phase: "window",
    windowBlocked: null,
    commands: (ctx) => [{ cwd: "web", script: "scripts/backfill/catalog-keys.ts", dry: [], apply: ["--apply", ...revalidateArgs(ctx)] }],
    async count(db) {
      return catalogSlugs(db);
    },
    async verify(db) {
      const r = await catalogSlugs(db);
      return ok(r, r.legendsWithoutSlug + r.positionsWithoutSlug + r.openingsWithoutSlug === 0 && r.mainlines === r.distinctNames, "an active catalogue row has no slug, or mainlines ≠ distinct opening names");
    },
  },
  {
    id: "explanations-to-r2",
    order: 8,
    ref: "B4",
    title: "explanations to R2 (local: a directory)",
    phase: "window",
    outsideParty: { name: "R2 replay-chess-media", local: "dir" },
    windowBlocked: null,
    commands: (ctx) => {
      const store = ctx.window ? "--store=r2" : `--store=dir:${ctx.r2Dir}`;
      return [{ cwd: "web", script: "scripts/backfill/explanations-to-r2.ts", dry: [store], apply: [store, "--apply", ...revalidateArgs(ctx)], verifyArgs: [store, "--verify"] }];
    },
    available: (ctx) => (ctx.window || ctx.r2Dir ? { ok: true } : { ok: false, status: "needs-option", reason: "--r2-dir <dir outside the repo> (the local stand-in for the bucket)" }),
    async count(db) {
      return explanationCounts(db);
    },
    async verify(db) {
      const r = await explanationCounts(db);
      return ok(r, r.toMove === 0 && r.hasExplanation === r.withExplanation, "explanations not moved, or count(hasExplanation) ≠ count(explanation)");
    },
  },
  {
    id: "learn-content",
    order: 9,
    ref: "B11, J7, J8",
    title: "practice positions, lessons, opening enrichment and popularity",
    phase: "window",
    windowBlocked: null,
    commands: (ctx) => [
      { cwd: "web", script: "scripts/backfill/legend-practice-seed.ts", dry: [], apply: ["--apply", ...revalidateArgs(ctx)] },
      {
        cwd: "web",
        script: "scripts/lessons/build.ts",
        dry: [],
        apply: ["--apply", `--reviewed-by=${ctx.lessonsReviewedBy ?? ""}`, "--publish", ...(ctx.window && ctx.healthUrl ? [`--health-url=${ctx.healthUrl}`] : []), ...revalidateArgs(ctx)],
      },
      { cwd: "web", script: "scripts/openings/enrich.ts", dry: [], apply: ["--apply", ...revalidateArgs(ctx)] },
      { cwd: "web", script: "scripts/openings/popularity.ts", dry: [], apply: ["--apply", ...revalidateArgs(ctx)] },
    ],
    available: (ctx) =>
      !ctx.lessonsReviewedBy
        ? { ok: false, status: "needs-option", reason: "--lessons-reviewed-by <name> (the chess-accuracy sign-off)" }
        : ctx.window && !ctx.healthUrl
          ? { ok: false, status: "needs-option", reason: "--health-url <deployed web>/api/health (lessons --publish on a non-loopback database)" }
          : { ok: true },
    async count(db) {
      return learnCounts(db);
    },
    async verify(db) {
      const r = await learnCounts(db);
      return ok(r, r.lessons >= r.lessonFiles && r.practiceUnsettled === 0, "a lesson source is not built, or a practice position is neither verified nor inactive");
    },
  },
  {
    id: "player-ratings",
    order: 10,
    ref: "—",
    title: "seed player ratings",
    phase: "window",
    windowBlocked: null,
    commands: (ctx) => [{ cwd: "web", script: "scripts/backfill/seed-player-ratings.ts", dry: ctx.window ? ["--remote"] : [], apply: ["--apply", ...(ctx.window ? ["--remote"] : [])] }],
    async count(db) {
      return ratingCounts(db);
    },
    async verify(db) {
      const r = await ratingCounts(db);
      return ok(r, r.maxPerUser <= 3 && r.outOfRange === 0, "more than 3 rows for a user, or a rating outside 400–2800");
    },
  },
  {
    id: "account-backfills",
    order: 11,
    ref: "B8, B12, B13",
    title: "usernames, derived preferences, participant names",
    phase: "window",
    windowBlocked: null,
    commands: () => [
      { cwd: "web", script: "scripts/backfill/usernames.ts", dry: [], apply: ["--apply"] },
      { cwd: "web", script: "scripts/backfill/prefs-derived.ts", dry: [], apply: ["--apply"] },
      { cwd: "web", script: "scripts/backfill/participant-names.ts", dry: [], apply: ["--apply"] },
    ],
    async count(db) {
      return accountCounts(db);
    },
    async verify(db) {
      const r = await accountCounts(db);
      return ok(r, r.withoutUsername === 0 && r.badUsername === 0 && r.participantsWithoutName === 0, "a non-system user without a valid username, or a participant without a name");
    },
  },
  {
    id: "tournaments",
    order: 12,
    ref: "B7",
    title: "tournaments (Phase 12; AD-4)",
    phase: "window",
    laterPhase: "P12",
    windowBlocked: null,
    commands: () => [{ cwd: "web", script: "scripts/backfill/tournaments.ts", dry: ["--dry-run"], apply: ["--apply"] }],
    available: (ctx) =>
      !ctx.variant.backfills.includes("tournaments")
        ? { ok: false, status: "not-in-variant", reason: `variant ${ctx.variant.id} has no tournaments backfill (its legacy tournaments stay on the legacy pages; adapter AD-4)` }
        : existsSync(path.join(WEB_DIR, "scripts/backfill/tournaments.ts"))
          ? { ok: true }
          : { ok: false, status: "missing-script", reason: "variant full lists tournaments but apps/web/scripts/backfill/tournaments.ts does not exist (merge P12 first)" },
    async count(db) {
      return { withoutSlug: (await has(db, "tournaments", "slug")) ? await scalarInt(db, `SELECT count(*)::int FROM tournaments WHERE slug IS NULL`) : -1 };
    },
    async verify(db) {
      const n = (await has(db, "tournaments", "slug")) ? await scalarInt(db, `SELECT count(*)::int FROM tournaments WHERE slug IS NULL`) : -1;
      return ok({ withoutSlug: n }, n === 0, "a tournament without a slug (ranks by score = old ranks by points is P12's script verification)");
    },
  },
  {
    id: "clerk-claims",
    order: 13,
    ref: "—",
    title: "Clerk claims (sync-clerk-claims + clerk-onboarded-claims)",
    phase: "window",
    outsideParty: { name: "Clerk Backend API", local: "none" },
    windowBlocked: null,
    commands: () => [
      { cwd: "web", script: "scripts/backfill/sync-clerk-claims.ts", dry: ["--dry-run"], apply: ["--allow-production"], env: { CLAIMS_BACKFILL_CONFIRM: "production" } },
      { cwd: "web", script: "scripts/backfill/clerk-onboarded-claims.ts", dry: [], apply: ["--apply"], env: { CLAIMS_BACKFILL_CONFIRM: "production" } },
    ],
    available: (ctx) => (ctx.window ? { ok: true } : { ok: false, status: "outside-party", reason: "Clerk's Backend API has no local fake (sync-clerk-claims calls api.clerk.com); the owner runs it in the window and checks 20 sampled session tokens" }),
    async count(db) {
      return { activeUsers: await scalarInt(db, `SELECT count(*)::int FROM users WHERE "isActive" AND "googleId" NOT LIKE 'system:%'`) };
    },
    async verify() {
      // Plan §6.5 step 13: "20 sampled users show md in a fresh session token": an owner check in the window
      // (backfill-all asks for it); the scripts' own exit codes cover the writes.
      return { ok: true, detail: {} };
    },
  },
  {
    id: "reconcile-billing",
    order: 14,
    ref: "B-L2",
    title: "subscriptions against the payment provider (billing seam)",
    phase: "window",
    outsideParty: { name: "payment provider (billing registry)", local: "mock" },
    windowBlocked: null,
    commands: () => [{ cwd: "web", script: "scripts/launch/reconcile-billing.ts", dry: [], apply: ["--apply"] }],
    available: (ctx) => (ctx.window || isLocalBillingEnv(ctx.env) ? { ok: true } : { ok: false, status: "needs-option", reason: "--upstream <loopback mock> (the provider's local stand-in)" }),
    async count(db) {
      return { subscriptions: await scalarInt(db, `SELECT count(*)::int FROM users WHERE "subscriptionId" IS NOT NULL`) };
    },
    async verify(db, ctx) {
      const { openReconcileProvider } = await import("./billing-reconcile");
      const { compareAll } = await import("../reconcile-billing");
      const provider = await openReconcileProvider(ctx.env, ctx.window ? [WINDOW_CONSENT_FLAG] : []);
      const r = await compareAll(db, provider);
      // Security review H1: failedReads = 0 is a hard gate (lib/reconcile-gate.ts); a failed verification stops backfill-all.
      const gate = reconcileGate({ differences: r.differences.length, failedReads: r.failedReads });
      return ok({ checked: r.checked, differences: r.differences.length, failedReads: r.failedReads, ended: r.ended }, gate.ok, gate.reason ?? undefined);
    },
  },
  {
    id: "bank-weakness",
    order: 15,
    ref: "B6-W, B-M5-1",
    title: "weakness inputs, mistake time pressure, mistake extraction (0 rows expected)",
    phase: "window",
    windowBlocked: null,
    commands: () => [
      { cwd: "web", script: "scripts/backfill/backfill-weakness-inputs.ts", dry: [], apply: ["--apply"] },
      { cwd: "web", script: "scripts/backfill/backfill-mistake-timepressure.ts", dry: [], apply: ["--apply"] },
      { cwd: "web", script: "scripts/backfill/enqueue-mistake-extraction.ts", dry: [], apply: ["--apply"] },
    ],
    async count(db) {
      return { analyses: await scalarInt(db, `SELECT count(*)::int FROM game_analyses`) };
    },
    async verify(db) {
      // Production has no analyses before the window (plan §6.5 step 15: each script reports 0 rows; run to prove the
      // predicates). The scripts' own exit codes cover a non-empty database.
      const analyses = await scalarInt(db, `SELECT count(*)::int FROM game_analyses`);
      return ok({ analyses }, true);
    },
  },
  {
    id: "milestones",
    order: 16,
    ref: "B14",
    title: "silent milestone evaluation per member with a game",
    phase: "after-open",
    windowBlocked: null,
    commands: () => [{ cwd: "web", script: "scripts/backfill/milestones-initial.ts", dry: [], apply: ["--apply"] }],
    async count(db) {
      return { members: await scalarInt(db, MILESTONE_GAP_SQL) };
    },
    async verify(db) {
      const left = await scalarInt(db, MILESTONE_GAP_SQL);
      const jobs = await scalarInt(db, `SELECT count(*)::int FROM jobs WHERE "dedupeKey" LIKE 'ms:%'`);
      return ok({ left, jobs }, left === 0, "a member with a game has no MILESTONES_EVALUATE job");
    },
  },
  {
    id: "legacy-analysis",
    order: 17,
    ref: "D14",
    title: "legacy games of entitled members, P4 budget, priority BACKLOG",
    phase: "after-open",
    outsideParty: { name: "analysis worker (signed kick)", local: "none" },
    windowBlocked: null,
    commands: () => [{ cwd: "db", script: "scripts/backfill/enqueue-analysis.ts", dry: ["--entitled-only", "--budget", "p4"], apply: ["--entitled-only", "--budget", "p4", "--apply"] }],
    async count(db, ctx) {
      return legacyShortfall(db, ctx.env);
    },
    async verify(db, ctx) {
      const r = await legacyShortfall(db, ctx.env);
      const queued = await scalarInt(db, `SELECT count(*)::int FROM jobs WHERE kind = 'ANALYZE_GAME' AND payload ->> 'reason' = 'backfill'`);
      return ok({ ...r, backlogJobs: queued }, r.members === 0, "an entitled member is still short of the P4 budget");
    },
  },
  {
    id: "first-imports",
    order: 18,
    ref: "OD-8",
    title: "first Chess.com imports of entitled linked members",
    phase: "after-open",
    outsideParty: { name: "Chess.com (through the worker)", local: "none" },
    windowBlocked: null,
    commands: () => [{ cwd: "web", script: "scripts/backfill/linked-accounts.ts", dry: ["--queue-imports"], apply: ["--apply", "--queue-imports"] }],
    async count(db) {
      return { linksWithoutRun: await scalarInt(db, NEVER_IMPORTED_SQL) };
    },
    async verify(db) {
      const left = await scalarInt(db, NEVER_IMPORTED_SQL);
      const runs = await scalarInt(db, `SELECT count(*)::int FROM import_runs`);
      return ok({ linksWithoutRun: left, runs }, left === 0, "a CHESSCOM link has no import run");
    },
  },
  {
    id: "posthog-alias",
    order: 19,
    ref: "B-L3",
    title: "PostHog alias of returning users",
    phase: "after-open",
    outsideParty: { name: "PostHog capture API", local: "sink" },
    windowBlocked: null,
    commands: () => [{ cwd: "web", script: "scripts/launch/posthog-alias.ts", dry: [], apply: ["--apply"] }],
    available: (ctx) => {
      const host = ctx.env.POSTHOG_HOST?.trim();
      if (ctx.window) return { ok: true };
      return host && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?/.test(host) ? { ok: true } : { ok: false, status: "needs-option", reason: "--posthog <loopback sink> (POSTHOG_HOST must be the local sink on loopback)" };
    },
    async count(db) {
      const { ALIAS_USERS_SQL } = await import("../posthog-alias");
      return { users: (await rows(db, ALIAS_USERS_SQL)).length };
    },
    async verify(db) {
      const { ALIAS_USERS_SQL } = await import("../posthog-alias");
      const users = (await rows(db, ALIAS_USERS_SQL)).length;
      const [a] = await rows<{ users: number | null }>(db, `SELECT (meta ->> 'users')::int AS users FROM audit_logs WHERE action = 'backfill.posthog_alias' ORDER BY id DESC LIMIT 1`);
      // Only people whose stored choice allows analytics count (0 right before opening: nobody has chosen yet).
      return ok({ users, aliased: a?.users ?? 0 }, (a?.users ?? -1) === users, "the last alias run did not cover every non-system user who allows analytics");
    },
  },
];

// ── shared verification queries ──────────────────────────────────────────────────────────────────────────────────

export const MILESTONE_GAP_SQL = `SELECT count(*)::int FROM users u
  WHERE EXISTS (SELECT 1 FROM game_players gp WHERE gp."userId" = u.id)
    AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j."dedupeKey" = 'ms:' || u.id::text)`;

export const NEVER_IMPORTED_SQL = `SELECT count(*)::int FROM linked_accounts la
  WHERE la.provider = 'CHESSCOM' AND NOT EXISTS (SELECT 1 FROM import_runs r WHERE r."linkedAccountId" = la.id)`;

async function trialLedgerMissing(db: Db, pepper: string | undefined): Promise<Record<string, number>> {
  const users = await rows<{ email: string }>(db, `SELECT email FROM users WHERE "trialStartedAt" IS NOT NULL`);
  if (!pepper) return { trialUsers: users.length, missing: users.length, pepperMissing: 1 };
  const { trialLedgerEmailHash } = await import("../../../lib/billing/trial-ledger");
  const hashes = [...new Set(users.map((u) => trialLedgerEmailHash(u.email, pepper)))];
  const present = hashes.length === 0 ? 0 : await scalarInt(db, `SELECT count(*)::int FROM trial_ledger WHERE "emailHash" = ANY($1::text[])`, hashes);
  return { trialUsers: users.length, addresses: hashes.length, missing: hashes.length - present };
}

async function profileLinks(db: Db): Promise<{ profiles: number; links: number; invalid: number; unlinkedValid: number }> {
  const linkTable = await has(db, "linked_accounts");
  const profiles = await rows<{ h: string; linked: boolean }>(
    db,
    linkTable
      ? `SELECT p."chessComHandle" AS h, EXISTS (SELECT 1 FROM linked_accounts la WHERE la."userId" = p."userId" AND la.provider = 'CHESSCOM') AS linked FROM chess_com_profiles p`
      : `SELECT p."chessComHandle" AS h, false AS linked FROM chess_com_profiles p`,
  );
  const invalid = profiles.filter((p) => !CHESSCOM_USERNAME_RE.test(p.h.trim())).length;
  const links = linkTable ? await scalarInt(db, `SELECT count(*)::int FROM linked_accounts WHERE provider = 'CHESSCOM'`) : 0;
  return { profiles: profiles.length, links, invalid, unlinkedValid: profiles.filter((p) => !p.linked && CHESSCOM_USERNAME_RE.test(p.h.trim())).length };
}

type CatalogSlugs = { legendsWithoutSlug: number; positionsWithoutSlug: number; openingsWithoutSlug: number; mainlines: number; distinctNames: number };

async function catalogSlugs(db: Db): Promise<CatalogSlugs> {
  const [r] = await rows<CatalogSlugs>(
    db,
    `SELECT (SELECT count(*)::int FROM legends WHERE "isActive" AND slug IS NULL) AS "legendsWithoutSlug",
            (SELECT count(*)::int FROM chess_positions WHERE "isActive" AND slug IS NULL) AS "positionsWithoutSlug",
            (SELECT count(*)::int FROM openings WHERE "isActive" AND slug IS NULL) AS "openingsWithoutSlug",
            (SELECT count(*)::int FROM openings WHERE "isMainline") AS mainlines,
            (SELECT count(DISTINCT name)::int FROM openings WHERE "isActive") AS "distinctNames"`,
  );
  return r!;
}

type ExplanationCounts = { toMove: number; hasExplanation: number; withExplanation: number };

async function explanationCounts(db: Db): Promise<ExplanationCounts> {
  const [r] = await rows<ExplanationCounts>(
    db,
    `SELECT (SELECT count(*)::int FROM chess_positions WHERE explanation IS NOT NULL AND "explanationUrl" IS NULL)
          + (SELECT count(*)::int FROM openings WHERE explanation IS NOT NULL AND "explanationUrl" IS NULL) AS "toMove",
            (SELECT count(*)::int FROM chess_positions WHERE "hasExplanation") + (SELECT count(*)::int FROM openings WHERE "hasExplanation") AS "hasExplanation",
            (SELECT count(*)::int FROM chess_positions WHERE explanation IS NOT NULL) + (SELECT count(*)::int FROM openings WHERE explanation IS NOT NULL) AS "withExplanation"`,
  );
  return r!;
}

async function learnCounts(db: Db): Promise<{ lessonFiles: number; lessons: number; practicePositions: number; practiceUnsettled: number }> {
  const { PRACTICE_POSITIONS } = await import("../../backfill/legend-practice-seed");
  const fens = PRACTICE_POSITIONS.map((p) => p.fen);
  const unsettled = await scalarInt(db, `SELECT count(*)::int FROM unnest($1::text[]) AS f(fen) WHERE NOT EXISTS (SELECT 1 FROM chess_positions p WHERE p.fen = f.fen AND (p."verifiedAt" IS NOT NULL OR NOT p."isActive"))`, fens);
  return {
    lessonFiles: lessonFiles(),
    lessons: await scalarInt(db, `SELECT count(*)::int FROM lessons`),
    practicePositions: fens.length,
    practiceUnsettled: unsettled,
  };
}

type RatingCounts = { maxPerUser: number; outOfRange: number; rows: number; usersWithout: number };

async function ratingCounts(db: Db): Promise<RatingCounts> {
  const [r] = await rows<RatingCounts>(
    db,
    `SELECT coalesce((SELECT max(n) FROM (SELECT count(*)::int AS n FROM player_ratings GROUP BY "userId") x), 0)::int AS "maxPerUser",
            (SELECT count(*)::int FROM player_ratings WHERE rating < 400 OR rating > 2800) AS "outOfRange",
            (SELECT count(*)::int FROM player_ratings) AS rows,
            (SELECT count(*)::int FROM users u WHERE u."isActive" AND u."googleId" NOT LIKE 'system:%' AND u.code NOT IN ${SYSTEM_CODES_SQL}
               AND NOT EXISTS (SELECT 1 FROM player_ratings pr WHERE pr."userId" = u.id)) AS "usersWithout"`,
  );
  return r!;
}

type AccountCounts = { withoutUsername: number; badUsername: number; participantsWithoutName: number };

async function accountCounts(db: Db): Promise<AccountCounts> {
  const [r] = await rows<AccountCounts>(
    db,
    `SELECT (SELECT count(*)::int FROM users WHERE "usernameKey" IS NULL AND "googleId" NOT LIKE 'system:%') AS "withoutUsername",
            (SELECT count(*)::int FROM users WHERE "usernameKey" IS NOT NULL AND "usernameKey" !~ '^[a-z0-9][a-z0-9_]{2,19}$') AS "badUsername",
            (SELECT count(*)::int FROM tournament_participants WHERE "userId" IS NOT NULL AND "displayName" IS NULL) AS "participantsWithoutName"`,
  );
  return r!;
}

async function legacyShortfall(db: Db, env: Env): Promise<Record<string, number>> {
  const { budgetShortfallSql, parseBudget } = await import("../../../../../packages/db/scripts/backfill/enqueue-analysis");
  const budget = parseBudget("p4", env)!;
  const [r] = await db.$queryRaw<{ members: number; games: number }[]>(budgetShortfallSql(budget) as never);
  return { members: r?.members ?? -1, games: r?.games ?? -1, memberCap: budget.member, trialCap: budget.trial };
}

/** The registry in plan order, checked against BACKFILL_STEP_IDS (a test pins it). */
export function stepsInOrder(): readonly BackfillStep[] {
  const ids = BACKFILL_STEPS.map((s) => s.id);
  if (ids.join(",") !== BACKFILL_STEP_IDS.join(",")) throw new Error("backfill-steps: the registry is out of order with BACKFILL_STEP_IDS");
  return BACKFILL_STEPS;
}

/** The steps of a variant (its `backfills`, plan order), with AD-4's tournaments entry kept for the report. */
export function stepsForVariant(variant: Pick<LaunchVariant, "backfills">): BackfillStep[] {
  return stepsInOrder().filter((s) => variant.backfills.includes(s.id) || s.id === "tournaments");
}
