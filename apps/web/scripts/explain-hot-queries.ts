/**
 * The P5 hot-query gate (phase-05 plan §9.1, §6.5, §12.2 "Index existence"; optimization §3.5.4). The web-side half of
 * REPO/scripts/explain-hot-queries.ts (P2/P3's gate): it plans the production statements of the Train, Home, review
 * bank fields and report services themselves (their `Prisma.Sql` builders, imported from lib/train, lib/home and
 * lib/reports, which resolve the web's `@/` imports, hence this file lives in apps/web).
 *
 *   cd apps/web && DATABASE_URL=postgresql://…@localhost:5432/replay npx tsx scripts/explain-hot-queries.ts [--check-indexes]
 *
 * 1. Every P5 index of docs/indexes.json (phase "P5") exists in pg_indexes, after `prisma migrate deploy` from scratch.
 *    `--check-indexes` stops here (the migration job's fast check).
 * 2. Every hot query below is EXPLAINed with `enable_seqscan` and `enable_sort` off (a throwaway CI database is nearly
 *    empty; a Seq Scan or a Sort that survives has no index path at all): the gate fails on a Seq Scan over a P5 table
 *    or `game_players`, and on a Sort over `training_cards`, `training_attempts`, `mistakes`, `mistake_occurrences` or
 *    `game_players`. The keyset orders `(due, id)` (bank list, due queue, preview) read training_cards_userId_deck_due
 *    in `due` order and break ties on `id` with an Incremental Sort over the rows of one `due` instant (presorted key
 *    `due`): that node is allowed for the queries that declare `tieBreak`, a full Sort never is.
 *
 * P6 (phase-06 plan §9.1, Q-W1…Q-W13): `p6HotQueries()` plans the Weakness Profile statements the same way, from their
 * own builders: the web's (TR-5, TR-7's own-card pick, TR-12, TR-13, the hub/Home reads, the kick CAS) and the worker's
 * (the recompute's inputs and examples, coverage, the progress probe, the final-batch trigger, the HOUSEKEEPING slice).
 * Each also refuses a Seq Scan over `weakness_snapshots`, `jobs` and `import_runs`; the slice's three sweeps (one
 * bounded batch over every member, Q-W13) may scan `users` and `weakness_snapshots`, never `game_players` or `jobs`.
 *
 * 3. P9 (phase-09 plan 9.2): every M9 index of packages/db/prisma/protected-indexes.txt (the "# M9" block) exists, and the
 *    rating hot paths are planned with the same rules (a Seq Scan over player_ratings fails too): the quick-match insert
 *    (its pair cap reads game_players_h2h_idx), the finish with the rating fragment and the effective-ratings read. The
 *    viewer read with its ratings LATERAL and Home's widened (h3) read are the "/api/me" and "HOME h3" entries above.
 *
 * P11 (phase-11 plan §9.3): `p11HotQueries()` adds the contact limit count, the support sweeps and the member search.
 *
 * P12 (phase-12 plan §9.2): `p12HotQueries()` plans the arena statements (TOU-1/2/3/6/7/11m, "mine", the join, INT-10's
 * reads, P2's finish with the tournament clause, the socket mirror and the finalize), and the "# M12" indexes must
 * exist. `--capture-p12 <file.md>` writes the ANALYZE capture (perf/explain/phase-12.md).
 *
 * P10 (phase-10 plan §9.1, §6.5): every M10 index of protected-indexes.txt (the "# M10" block) exists, and
 * `p10HotQueries()` plans the profile reads (header by usernameKey, ratings, rated rows, links, milestones, strengths,
 * the viewer statement on game_players_h2h_idx, the search on users_username_prefix_idx, the Stats CTE), the prefs
 * write, the export check, and the worker's notification statements (the drain claim on notifications_pending_idx, the
 * reminder minutes and candidates, trained-today, the email budget reservation) from their own builders. A Seq Scan
 * over `users`, `notifications`, `user_settings`, `push_subscriptions`, `data_export_jobs`, `user_milestones` or
 * `game_players` fails (plan §9.1: "fails on a Seq Scan over game_players, users or notifications").
 * `--capture-p10 <file.md>` instead writes the plan's EXPLAIN (ANALYZE, BUFFERS) capture of those statements on the
 * database's heaviest member (the most game_players rows; plain EXPLAIN for the writes, which are never executed) to
 * <file.md> (docs/perf/p10-plans.md), with the natural plans (no planner switches).
 *
 * Plain EXPLAIN (never executed), so the writes are planned safely; still, only a local or CI Postgres is accepted.
 * Exit 0 = pass; 1 = a missing index or a bad plan (printed); 2 = setup error.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPrismaClient, Prisma } from "@repo/db";
import { createMatchedGameSql, finishGameSql } from "@repo/db/live";
import { acceptChecksSql, acceptUpdateSql } from "@repo/domain/play/acceptChallenge";
import { insertChallengeSql } from "@repo/domain/play/createChallenge";
import { challengePublicSql } from "@repo/domain/play/getChallengePublic";
import { createPositionShareSql, ownerLiveGameSql } from "@repo/domain/shares/sql";
import { getEffectiveRatingsSql } from "@repo/domain/ratings/getEffectiveRatings";
import { VIEWER_SQL } from "@/lib/auth/viewer";
import { continueGamesSql, recentGamesSql, startHereSql, topThemeSql, weekGamesSql, weekPuzzlesSql } from "@/lib/home/home.server";
import { recentReportsSql, reportTargetSql } from "@/lib/reports/reports.server";
import { reviewReadSql } from "@/lib/services/analysis/review-sql";
import { dayAttemptsSql, lockProfileSql, w1ReadSql, w1WriteSql } from "@/lib/train/attempts.server";
import { dueSummarySql } from "@/lib/train/badges.server";
import { bankFacetsSql, bankRowsSql, dueCardsSql, lastGameSql, themeMasterySql } from "@/lib/train/bank.server";
import { recentDaysSql } from "@/lib/train/day.server";
import { momentLinkSql } from "@/lib/train/links.server";
import { profileSql } from "@/lib/train/profile.server";
import {
  cardsByKeySql,
  duePuzzleCardsSql,
  gameCardsSql,
  recentPuzzlesSql,
  reuseSql,
  sessionAttemptsByRefSql,
  sessionAttemptsSql,
  sessionSql,
} from "@/lib/train/sessions.server";
import { duePreviewSql, todaysAttemptsSql } from "@/lib/train/today.server";
import { requestRecomputeSql, weaknessKickCasSql } from "@repo/db/weakness-jobs";
import { JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import {
  activeImportsSql,
  bankThemeCountsSql,
  lastAnalysedSql,
  latestSnapshotSql,
  scopeCountsSql,
  weaknessJobsSql,
  weaknessProfileSql,
} from "@/lib/train/weakness.server";
import { markSeenSql, upsertScopeSql } from "@/lib/train/weakness-write.server";
import { weaknessOwnCardsSql } from "@/lib/train/sessions.server";
// The worker's weakness statements themselves, not copies (as packages/db/scripts/explain-hot.ts reads the worker's queue SQL).
import { weaknessInputsStatement } from "../../analysis-worker/src/weakness/load";
import { examplesStatement } from "../../analysis-worker/src/weakness/examples";
import { coverageStatement } from "../../analysis-worker/src/weakness/coverage";
import { probeStatement } from "../../analysis-worker/src/weakness/progressEmitter";
import { weaknessContextStatement } from "../../analysis-worker/src/weakness/context";
import { analysisTriggerStatement } from "../../analysis-worker/src/weakness/triggers";
import { bumpVersionStatement, snapshotUpsertStatement } from "../../analysis-worker/src/weakness/write";
import { defaultWeaknessSettings } from "../../analysis-worker/src/weakness/settings";
import { failedMetrics } from "@repo/chess-training/weakness/compute";
import { healSweepStatement, pruneSnapshotsStatement, weeklyRollStatement } from "../../analysis-worker/src/scheduler/recurring/weakness";
import { myGamesSql } from "@/lib/data/search";
import { durableCountsSql, pruneSupportRequestsSql, retryCandidatesSql, sentTodaySql } from "@/lib/support/contact.server";
// P10's own builders: the worker's notification statements and the domain's prefs write here; the web's profile,
// export and username builders (`import "server-only"` modules) are loaded by p10HotQueries() after the stub.
import { patchPreferencesSql } from "@repo/domain/prefs/patchPreferences";
import { claimStatement } from "../../analysis-worker/src/notify/dispatcher";
import { reserveEmailStatement } from "../../analysis-worker/src/notify/budget";
import { reminderCandidatesStatement, reminderMinutesStatement, trainedTodayStatement } from "../../analysis-worker/src/jobs/notify/reminders";
// P12's own builders (phase-12 plan §9.2): the domain's arena statements (join, pairing, standings, finalize), the socket
// mirror's load and P2's finish with the tournament clause; the web's list, snapshot and "mine" reads are loaded by
// p12HotQueries() after the server-only stub.
import { joinInsertSql, joinUpdateSql } from "@repo/domain/tournaments/join";
import { freezeRanksSql } from "@repo/domain/tournaments/lifecycle";
import { pairingChecksSql, pairingMembersSql, tournamentForPairingSql } from "@repo/domain/tournaments/pairing";
import { finalRowsSql, myResultsSql, myStateSql, participantsPageSql, standingsPageSql } from "@repo/domain/tournaments/standings";
import { loadParticipantsSql } from "@repo/db/tournaments";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(WEB, "../..");
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "postgres"]);

/** The P5 tables, and the ones a hot query may never Sort. */
export const P5_TABLES = [
  "mistakes",
  "mistake_occurrences",
  "training_cards",
  "training_attempts",
  "training_sessions",
  "training_days",
  "theme_mastery",
  "training_profiles",
  "reports",
] as const;
/** P9's tables whose reads must use an index (phase-09 plan 9.2). */
export const P9_TABLES = ["player_ratings", "challenges", "shares"] as const;
const NO_SEQ = [...P5_TABLES, ...P9_TABLES, "game_players"];
const NO_SORT = ["training_cards", "training_attempts", "mistakes", "mistake_occurrences", "game_players"];

export type P5HotQuery = {
  name: string;
  sql: Prisma.Sql | string | { text: string; values: readonly unknown[] };
  /** More tables this statement may never Seq Scan (P6). */
  noSeq?: readonly string[];
  tieBreak?: boolean;
  /** Tables whose Sort this statement may keep (P3's own rules for its reads; see the entries). */
  allowSort?: string[];
  /**
   * Index names the plan must use (P9 §9.2 names the index of each hot statement). An entry that is a list of groups
   * passes when the plan uses every index of ANY group: a member's live game is found either by the partial open-games
   * index or by the two per-player indexes, whichever the planner rightly prefers for the data (verify-2 M-1 / N3).
   */
  uses?: (string | string[][])[];
};

/**
 * A member's live games: the live rows by status (the partial open-games index, or the plain status index, which the
 * planner prefers while few games are live, as on every realistic database), or both per-player indexes (a BitmapOr,
 * for a member with few games). Any of them is a correct plan; what the gate forbids is a Seq Scan of `games` (NO_SEQ).
 * FIX-3: the createMatchedGame busy check reads the same rows (it planned on games_status_idx on reg_int).
 */
const LIVE_GAMES_OF_MEMBER: string[][] = [
  ["games_open_idx"],
  ["games_status_idx"],
  ["games_white_player_idx", "games_black_player_idx"],
  // P12 (M12 §6.2): `games_tournament_live_idx` is partial `WHERE status = 'IN_PROGRESS'`, so it holds exactly the live
  // rows the status index would return; the planner picks it while few games are live (INTEGRATE-1, p12reg).
  ["games_tournament_live_idx"],
];

/** P3's review reads pick the member row with a LATERAL `ORDER BY … LIMIT 1` over the ≤ 2 rows of one game (P3's gate: noSort []). */
const P3_REVIEW_SORT = ["game_players"];

const U = 1n;
const NOW = new Date("2026-11-12T19:00:00.000Z");
const REL = new Date("2026-11-13T08:00:00.000Z");
const REF = "cxxxxxxxxxxxxxxxxxxxxxxxx";
const IDS = Array.from({ length: 500 }, (_, i) => `p${String(i).padStart(4, "0")}`);
const KEYS = ["m_aaaaaaaaaaaa", "m_bbbbbbbbbbbb", "p_00abc"];

/** Every P5 hot statement (§9.1), built by the services' own builders with sample binds. */
export function p5HotQueries(): P5HotQuery[] {
  return [
    // R1 / R2 / HOME / W1 response: statement (a) and the training state batch.
    { name: "R1 (a) due summary (training_cards_userId_deck_due_idx)", sql: dueSummarySql(U, NOW, REL) },
    { name: "R1 (b) week + today's training_days (PK range)", sql: recentDaysSql(U, "2026-11-12") },
    { name: "R1 (c) due preview ≤ 4 (due idx + mistakes_pkey)", sql: duePreviewSql(U, NOW), tieBreak: true },
    { name: "R1 (d) theme mastery (PK prefix)", sql: themeMasterySql(U) },
    { name: "R1 (e) training profile (PK)", sql: profileSql(U) },
    { name: "R1 plan: today's graded attempts (userId, reviewedAt)", sql: todaysAttemptsSql(U, NOW, REL) },
    // R2
    { name: "R2 complete page ≤ 301 rows (due idx + mistakes_pkey + games_pkey)", sql: bankRowsSql(U, { now: NOW, limit: 301 }), tieBreak: true },
    {
      name: "R2 paged, cursor + filters (due idx, keyset)",
      sql: bankRowsSql(U, { now: NOW, filter: { view: "due", theme: "fork", phase: "middlegame", source: "own" }, after: { due: NOW, id: 9n }, limit: 51 }),
      tieBreak: true,
    },
    { name: "R2 facets (GROUPING SETS over the user's range)", sql: bankFacetsSql(U) },
    { name: "R2 empty bank: the newest analysed game", sql: lastGameSql(U) },
    // Review bank fields (A1 / A2 under `train`), A6.
    { name: "A1 review read with bank fields (one statement)", sql: reviewReadSql("review", { viewerId: U, ref: REF, admin: false, bank: true }), allowSort: P3_REVIEW_SORT },
    { name: "A2 status read with bank fields (one statement)", sql: reviewReadSql("status", { viewerId: U, ref: REF, admin: false, bank: true }), allowSort: P3_REVIEW_SORT },
    { name: "A1/A2 probe with the bank token", sql: reviewReadSql("probe", { viewerId: U, ref: REF, admin: false, bank: true }), allowSort: P3_REVIEW_SORT },
    { name: "A6 moment link (games ref → player → occurrence → mistake → card)", sql: momentLinkSql(U, REF, 36) },
    // W2 / W3 / W4 / R3
    { name: "W2 due queue ≤ 50 (due idx)", sql: dueCardsSql(U, NOW, { theme: "fork" }), tieBreak: true },
    { name: "W2 reuse + durable session limit (userId, startedAt)", sql: reuseSql(U, NOW, "BANK", "f".repeat(32)) },
    { name: "W2 explicit cards by key (userId, itemKey)", sql: cardsByKeySql(U, KEYS) },
    { name: "W2 a game's moment cards (PK / unique lookups)", sql: gameCardsSql(U, REF) },
    { name: "W2 due PUZZLE cards of a theme (due idx)", sql: duePuzzleCardsSql(U, NOW, "fork"), tieBreak: true },
    { name: "W2/W3 recently seen puzzles ≤ 500 ids (training_attempts_puzzle_idx)", sql: recentPuzzlesSql(U, IDS, NOW) },
    { name: "R3/W3/W4 session by ref (referenceId key)", sql: sessionSql(U, REF) },
    { name: "R3/W4 a session's attempts (userId, reviewedAt)", sql: sessionAttemptsSql(U, 5n, NOW) },
    { name: "R3/W4 summary: a session's attempts by its ref (referenceId key → userId, reviewedAt)", sql: sessionAttemptsByRefSql(U, REF) },
    // W1
    {
      name: "W1 locked read: profile, cards, sessions, themes FOR UPDATE + duplicates, graded items, day rows (one statement)",
      sql: w1ReadSql(U, { keys: KEYS, refs: [REF], ids: ["6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b"], dayFrom: "2026-11-10", dayTo: "2026-11-14" }),
    },
    { name: "W1 profile lock after a first write (PK)", sql: lockProfileSql(U) },
    { name: "W1 open plans' earlier graded attempts (userId, reviewedAt)", sql: dayAttemptsSql(U, [{ day: "2026-11-12", from: NOW, to: REL }]) },
    {
      name: "W1 batch write (one statement: cards, new cards, attempts, days, themes, sessions, profile)",
      sql: w1WriteSql(U, {
        cards: [{ id: "1", repsBefore: 0, due: NOW.toISOString(), s: 4, d: 5, ed: 0, sd: 4, ls: 0, reps: 1, lapses: 0, state: "REVIEW", lr: NOW.toISOString(), m: 1 }],
        newCards: [],
        attempts: [],
        days: [{ day: "2026-11-12", br: 1, ni: 0, pd: 0, ms: 1000, bits: 0, tz: "UTC", dsh: 4 }],
        themes: [],
        sessions: [{ id: "5", total: 1, solved: 1, firstTry: 1, withHint: 0, items: null }],
        profile: { r: 1500, rd: 200, vol: 0.06, n: 1, ss: 1, ds: 1, dsb: 1, lad: "2026-11-12" },
      }),
    },
    // HOME-1
    { name: "HOME h1 newest 3 games (userId, endedAt DESC, gameId DESC)", sql: continueGamesSql(U) },
    { name: "HOME h4 recent 8 games", sql: recentGamesSql(U) },
    { name: "HOME h3 this week's games", sql: weekGamesSql(U, NOW) },
    { name: "HOME h3 this week's puzzles", sql: weekPuzzlesSql(U, NOW) },
    { name: "HOME h2 top bank theme", sql: topThemeSql(U) },
    { name: "HOME h6 featured legend position", sql: startHereSql() },
    // /api/me with the badge facts (one statement), W7.
    { name: "/api/me viewer statement with the badge facts", sql: VIEWER_SQL.replace(/\$1/g, "'user_explain'") },
    { name: "W7 the viewer's reports of 24 h (reporterId, createdAt)", sql: recentReportsSql(U, NOW, { targetType: "mistake", targetRef: REF }) },
    { name: "W7 mistake target by card key (userId, itemKey) → mistakes_pkey", sql: reportTargetSql(U, { targetType: "mistake", targetRef: "m_abc" }) },
    { name: "W7 puzzle target visible to the viewer", sql: reportTargetSql(U, { targetType: "puzzle", targetRef: "00abc" }) },
    // m5c: the import purge's Mistake Bank step (import_purge_bank, once per purge batch).
    ...purgeBankQueries(),
  ];
}

/**
 * P11 (phase-11 plan §9.3; FIX-1, verify-1 plan m7): the contact form's durable limit count, the daily send budget, the
 * support-retry and support-prune sweeps (all on support_requests_createdAt_idx, never a Seq Scan of the table), and
 * the member search's own games (game_players_userId_endedAt_gameId_idx in index order: no Seq Scan, no Sort).
 */
export async function p11HotQueries(): Promise<P5HotQuery[]> {
  const SUPPORT = ["support_requests"];
  return [
    { name: "P11 contact durable limit counts (support_requests_createdAt_idx)", sql: durableCountsSql("a".repeat(32), "ana+x@example.test", NOW), noSeq: SUPPORT },
    { name: "P11 contact daily send budget (createdAt range)", sql: sentTodaySql(NOW), noSeq: SUPPORT },
    { name: "P11 support-retry candidates (createdAt range)", sql: retryCandidatesSql(NOW), noSeq: SUPPORT },
    { name: "P11 support-prune (createdAt < cut-off)", sql: pruneSupportRequestsSql(NOW), noSeq: SUPPORT },
    { name: "P11 member search: own finished games by opponent (userId, endedAt DESC, gameId DESC)", sql: await myGamesSql(U, "tal_fan", 10) },
  ];
}

/** P6 tables a Weakness Profile statement may never Seq Scan. */
const P6_NO_SEQ = ["weakness_snapshots", "jobs", "import_runs"] as const;
/** The HOUSEKEEPING sweeps' (Q-W13) rule: one bounded batch over every member may scan these two, never the rest. */
const P6_SWEEP_NO_SEQ = ["jobs", "import_runs"] as const;
const SINCE = new Date("2026-05-12T00:00:00.000Z");
const WK_USER = "1";
const TCS = ["BLITZ", "RAPID"];

/** Every P6 hot statement (§9.1, Q-W1…Q-W13), from the web's and the worker's own builders with sample binds. */
export function p6HotQueries(): P5HotQuery[] {
  const s = defaultWeaknessSettings();
  const scope = { timeClasses: TCS as never, maxGames: 300 as const };
  const trigger = analysisTriggerStatement([WK_USER, "2"], s);
  return [
    // TR-5 (and the hub / Home reads: Q-W1 ‖ Q-W2)
    { name: "P6 Q-W1 latest snapshot (weakness_snapshots_pkey, newest week)", sql: latestSnapshotSql(U), noSeq: P6_NO_SEQ },
    { name: "P6 Q-W2 bank theme counts (training_cards_userId_*)", sql: bankThemeCountsSql(U, NOW), noSeq: P6_NO_SEQ },
    { name: "P6 Q-W4 profile: version, seen, scope (training_profiles_pkey)", sql: weaknessProfileSql(U), noSeq: P6_NO_SEQ },
    { name: "P6 Q-W3 jobs: active analyses / recompute / imports + the FAILED row (jobs_user_active_idx, dedupeKey)", sql: weaknessJobsSql(U), noSeq: P6_NO_SEQ },
    { name: "P6 Q-W3 in-scope counts (game_players_userId_endedAt_gameId_idx)", sql: scopeCountsSql(U, SINCE), noSeq: P6_NO_SEQ },
    { name: "P6 TR-5 running imports (import_runs_one_active)", sql: activeImportsSql(U), noSeq: P6_NO_SEQ },
    { name: "P6 Q-W3b last analysed in scope", sql: lastAnalysedSql(U, SINCE), noSeq: P6_NO_SEQ },
    // TR-7 weakness drill, TR-12, TR-13, the kick CAS
    { name: "P6 Q-W7 own cards of a pattern (training_cards due idx + mistakes_pkey)", sql: weaknessOwnCardsSql(U, NOW, "fork"), noSeq: P6_NO_SEQ,
      // Plan §9.1: an index scan of the member's BANK cards, then a Sort of the pattern's ≤ bank-size rows (the order is
      // computed: due-now first, mastery, recency), never a Seq Scan.
      allowSort: ["training_cards", "mistakes"] },
    {
      name: "P6 TR-12 recompute request (jobs_dedupeKey_key upsert)",
      sql: requestRecomputeSql({ userId: U, trigger: "user", priority: JOB_PRIORITY.USER_OPENED, runAt: NOW, debounceSec: 0, now: NOW }),
      noSeq: P6_NO_SEQ,
    },
    {
      name: "P6 TR-12 scope upsert (training_profiles_pkey)",
      sql: upsertScopeSql(U, { timeClasses: ["BLITZ"] as never, months: 6, maxGames: 300 }, { puzzleRating: 1500, puzzleRd: 350, puzzleVol: 0.06 }),
      noSeq: P6_NO_SEQ,
    },
    { name: "P6 Q-W9 mark seen (training_profiles_pkey)", sql: markSeenSql(U, 2), noSeq: P6_NO_SEQ },
    { name: "P6 Q-W12 kick CAS (jobs_dedupeKey_key)", sql: weaknessKickCasSql(U, NOW), noSeq: P6_NO_SEQ },
    // The worker: RECOMPUTE_WEAKNESS, J4 coverage, progress, the final-batch trigger
    { name: "P6 worker context: member, entitlement, profile scope (PKs)", sql: weaknessContextStatement(WK_USER), noSeq: P6_NO_SEQ },
    { name: "P6 Q-W5 recompute inputs ≤ 300 sides (game_players_userId_endedAt_gameId_idx + games_pkey)", sql: weaknessInputsStatement(WK_USER, SINCE, TCS), noSeq: P6_NO_SEQ },
    { name: "P6 Q-W6 examples from the bank (training_cards + mistakes)", sql: examplesStatement(WK_USER, ["fork", "rc:timePressure"]), noSeq: P6_NO_SEQ,
      // Plan §9.1: the member's mistakes by the userId prefix → Unique/Sort per theme.
      allowSort: ["mistakes"] },
    {
      name: "P6 Q-W10 snapshot upsert (weakness_snapshots_pkey)",
      sql: snapshotUpsertStatement({
        userId: WK_USER,
        weekStart: "2026-11-09",
        status: "INSUFFICIENT",
        timeClasses: ["BLITZ", "RAPID"],
        since: SINCE,
        gamesInScope: 12,
        gamesAnalysed: 12,
        ratingBandMin: null,
        ratingBandMax: null,
        metrics: failedMetrics({
          code: "explain",
          at: NOW,
          scope: { timeClasses: ["BLITZ", "RAPID"], months: 6, maxGames: 300 },
          since: SINCE,
          inScope: 12,
          analysed: 12,
          baseline: { id: "v1", profile: "sf18-v1" },
        }),
        headline: null,
      }),
      noSeq: P6_NO_SEQ,
    },
    { name: "P6 Q-W10 version bump (training_profiles_pkey)", sql: bumpVersionStatement(WK_USER), noSeq: P6_NO_SEQ },
    {
      name: "P6 J4 coverage picks + enqueue (game_players idx, jobs_dedupeKey_key)",
      sql: coverageStatement({ userId: WK_USER, scope, since: SINCE, trialing: false, caps: { member: 100, trial: 20 }, eager: { cap: 200, eagerTrial: 20 }, snapshot: false } as never),
      noSeq: P6_NO_SEQ,
    },
    { name: "P6 progress probe (game_players idx, jobs_user_active_idx, import_runs)", sql: probeStatement(WK_USER, SINCE, scope), noSeq: P6_NO_SEQ },
    ...(trigger ? [{ name: "P6 final-batch `analysis` trigger (weakness_snapshots_pkey, jobs_dedupeKey_key)", sql: trigger, noSeq: P6_NO_SEQ }] : []),
    // HOUSEKEEPING slice (Q-W13): bounded sweeps
    { name: "P6 Q-W13 weekly roll (sweep)", sql: weeklyRollStatement(s), noSeq: P6_SWEEP_NO_SEQ, allowSort: ["game_players"] },
    { name: "P6 Q-W13 heal sweep (sweep)", sql: healSweepStatement(s), noSeq: P6_SWEEP_NO_SEQ, allowSort: ["game_players"] },
    { name: "P6 Q-W13 prune to 12 weeks (sweep)", sql: pruneSnapshotsStatement(), noSeq: P6_SWEEP_NO_SEQ },
  ];
}

const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** P9's rating hot paths (phase-09 plan 9.2), built by their own builders with sample binds. */
export function p9HotQueries(): P5HotQuery[] {
  const startsAt = new Date(NOW.getTime() + 3_000);
  const side = (userId: bigint, rating: number) => ({
    userId,
    rating,
    rd: 80,
    volatility: 0.06,
    games: 6,
    peak: 1200,
    peakAt: NOW,
    seededFrom: null,
    seedRating: null,
    seedRd: null,
    ratingAfter: Math.round(rating),
    ratingDelta: 8,
  });
  return [
    {
      name: "P9 createMatchedGame (busy check: the members' live games; pair cap on game_players_h2h_idx; games + 2 game_players, one statement)",
      uses: [LIVE_GAMES_OF_MEMBER, "game_players_h2h_idx"],
      sql: createMatchedGameSql({
        ref: REF,
        white: { userId: 1n, name: "a", rating: 1184 },
        black: { userId: 2n, name: "b", rating: 1212 },
        initialSeconds: 300,
        incrementSeconds: 3,
        startingFen: INITIAL_FEN,
        ratedEligible: true,
        startsAt,
        joinDeadline: new Date(startsAt.getTime() + 20_000),
      }).sql,
    },
    {
      name: "P9 finish with the rating fragment (player_ratings_pkey upsert, one statement)",
      sql: finishGameSql({
        gameId: 9n,
        moves: "e2e4 e7e5",
        clocksMs: [300_000, 300_000],
        plyCount: 2,
        fen: INITIAL_FEN,
        whiteTimeMs: 290_000,
        blackTimeMs: 291_000,
        method: "RESIGNATION",
        winner: "w",
        pgn: null,
        endedAt: NOW,
        ratings: { pool: "BLITZ", w: side(1n, 1192.4), b: side(2n, 1204.1) },
      }),
    },
    { name: "P9 effective ratings of 2 members (users_pkey, linked_accounts key, player_ratings_pkey)", sql: getEffectiveRatingsSql([1n, 2n]) },
    // The challenge and share hot paths (plan 9.2; verify-1 plan minor 2: these had no EXPLAIN gate). `challenges` and
    // `shares` are in NO_SEQ. `uses` names an index only where the plan is not a cost tie on the near-empty CI table:
    // there the planner picks any of the (equally cheap) challenges indexes, so those entries assert "no Seq Scan".
    { name: "P9 CHL-3 accept: the conditional UPDATE by code (challenges_code_key)", sql: acceptUpdateSql("ABCD2345", 2n) },
    { name: "P9 CHL-3 accept checks: live games (games_open_idx or the player indexes), pair cap (game_players_h2h_idx)", sql: acceptChecksSql(2n, 1n), uses: [LIVE_GAMES_OF_MEMBER, "game_players_h2h_idx"] },
    { name: "P9 CHL-1 create: daily cap, open links, auto-cancel, insert (challenges_creatorId_status_idx)", sql: insertChallengeSql({
      code: "ABCD2345",
      creatorId: 1n,
      start: { startFrom: "START", fen: INITIAL_FEN, chessPositionId: null, shareId: null, rated: { kind: "standard" } },
      initialSeconds: 300,
      incrementSeconds: 3,
      creatorColor: "random",
      rated: true,
    }) },
    { name: "P9 CHL-2 public projection (challenges_code_key)", sql: challengePublicSql("ABCD2345") },
    { name: "P9 SP-1 durable cap + insert (shares_owner_created_idx)", sql: createPositionShareSql({
      ownerId: 1n,
      code: "abcd2345",
      fen: INITIAL_FEN,
      chessPositionId: null,
      gameId: null,
      ply: null,
      color: null,
      title: null,
      subtitle: "White to move",
      note: null,
      themes: [],
    }), uses: ["shares_owner_created_idx"] },
    { name: "P9 SP-1 the sharer's live game (games_open_idx or the player indexes)", sql: ownerLiveGameSql(1n), uses: [LIVE_GAMES_OF_MEMBER] },
  ];
}

/** P10's tables whose hot reads must use an index (phase-10 plan §9.1). */
export const P10_TABLES = ["users", "notifications", "user_settings", "push_subscriptions", "data_export_jobs", "user_milestones"] as const;

/** P10's hot paths (phase-10 plan §9.1), built by their own builders with sample binds. */
export async function p10HotQueries(b: { userId: bigint; otherId: bigint; key: string } = { userId: 1n, otherId: 2n, key: "p10a_01" }): Promise<P5HotQuery[]> {
  await import("../test/helpers/server-only-stub");
  const { linkedAccountsSql, milestonesSql, playerHeaderSql, playerRatingsSql, playerSearchSql, ratedRowsSql, strengthsSql, viewerRelationSql } = await import("@/lib/data/players");
  const { playerStatsSql } = await import("@/lib/data/player-stats");
  const { latestExportSql } = await import("@/lib/services/export");
  const { freeKeysSql, usernameFactsSql } = await import("@/lib/services/username");
  const since = new Date(NOW.getTime() - 90 * 86_400_000);
  const noSeq = [...P10_TABLES];
  return [
    // Equality on "usernameKey" is served by its unique index or by the partial text_pattern_ops one (equal cost on a
    // small table): either is an index path; the gate's point is no Seq Scan of users.
    { name: "P10 PLY-1 header by usernameKey (users_usernameKey_key or users_username_prefix_idx)", sql: playerHeaderSql(b.key), noSeq, uses: [[["users_usernameKey_key"], ["users_username_prefix_idx"]]] },
    { name: "P10 PLY-1 ratings (player_ratings_pkey)", sql: playerRatingsSql(b.userId), noSeq },
    { name: "P10 PLY-2/ME-19 rated rows of 90 days (game_players userId, endedAt)", sql: ratedRowsSql(b.userId, since, true, "blitz"), noSeq },
    { name: "P10 PLY-1 linked accounts", sql: linkedAccountsSql(b.userId), noSeq },
    { name: "P10 PLY-5 milestones (user_milestones by userId)", sql: milestonesSql(b.userId), noSeq },
    { name: "P10 PLY-1 strengths (weakness_snapshots_pkey prefix)", sql: strengthsSql(b.userId, false), noSeq: [...noSeq, "weakness_snapshots"] },
    { name: "P10 PLY-7 viewer bits: blocks + h2h (game_players_h2h_idx), one statement", sql: viewerRelationSql(b.otherId, b.userId), noSeq, uses: ["game_players_h2h_idx"] },
    { name: "P10 PLY-6 / ME-search prefix search (users_username_prefix_idx)", sql: playerSearchSql(b.key.slice(0, 4), 8, b.otherId, new Date()), noSeq, uses: ["users_username_prefix_idx"] },
    { name: "P10 PLY-4 / ME-20 Stats CTE (game_players userId, endedAt range)", sql: playerStatsSql(b.userId, "blitz", NOW, true), noSeq },
    { name: "P10 ME-3b prefs write (user_settings_pkey)", sql: patchPreferencesSql(b.userId, { board: { theme: "walnut" } }), noSeq },
    { name: "P10 ME-13a latest export, locked (data_export_jobs_userId_requestedAt_idx)", sql: latestExportSql(b.userId, true), noSeq },
    { name: "P10 ME-12 username facts (users_usernameKey_key, history)", sql: usernameFactsSql(b.userId, b.key, true), noSeq },
    { name: "P10 ME-11 free keys (users_usernameKey_key, history)", sql: freeKeysSql([b.key, `${b.key}x`], b.userId, NOW), noSeq },
    { name: "P10 drain claim (notifications_pending_idx, FOR UPDATE SKIP LOCKED)", sql: claimStatement(NOW.getTime()), noSeq, uses: ["notifications_pending_idx"] },
    { name: "P10 reminder minutes (user_settings_reminder_idx, index only)", sql: reminderMinutesStatement(), noSeq },
    { name: "P10 reminder candidates of a minute (user_settings_reminder_idx, training_cards by userId)", sql: reminderCandidatesStatement([810], NOW.getTime(), null), noSeq },
    { name: "P10 trained today (training_days_pkey)", sql: trainedTodayStatement([{ userId: String(b.userId), day: "2026-12-02" }]), noSeq },
    { name: "P10 email budget reservation (email_budget_days_pkey)", sql: reserveEmailStatement(true), noSeq },
  ];
}

/** The M10 index names (phase-10 plan 6.4): the "# M10" block of packages/db/prisma/protected-indexes.txt. */
export function p10IndexNames(): string[] {
  return protectedBlock("# M10");
}

export const P12_TABLES = ["tournaments", "tournament_participants", "tournament_positions", "games"] as const;

export type P12Binds = { slug: string; tournamentId: bigint; userId: bigint; userIds: [bigint, bigint]; refs: [string, string]; gameId: bigint };
const P12_SAMPLE: P12Binds = { slug: "friday-opera-arena-txc", tournamentId: 1n, userId: 1n, userIds: [1n, 2n], refs: ["cxxxxxxxxxxxxxxxxxxxxxxx1", "cxxxxxxxxxxxxxxxxxxxxxxx2"], gameId: 1n };

/**
 * P12's hot paths (phase-12 plan §9.2 "Query plan checks"): TOU-1 (counts and every tab's page), TOU-2 (snapshot and the
 * top-board hint), TOU-3, TOU-6 (the window over the standings), TOU-7, TOU-11m, ME "mine", the join transaction,
 * INT-10's pairing reads, P2's finish with the tournament clause, the socket mirror's load and INT-11b's finalize. Built
 * by their own builders with sample binds; none may Seq Scan a tournament table or `games`.
 */
export async function p12HotQueries(b: P12Binds = P12_SAMPLE): Promise<P5HotQuery[]> {
  await import("../test/helpers/server-only-stub");
  const { listCountsSql, listPageSql, mineSql, snapshotSql, topBoardHintSql } = await import("@/lib/data/tournaments");
  const noSeq = [...P12_TABLES];
  const now = NOW;
  return [
    { name: "P12 TOU-1 counts (page 1)", sql: listCountsSql(), noSeq },
    { name: "P12 TOU-1 live page (tournaments_visibility_status_scheduledStartAt_idx)", sql: listPageSql("live", null, 20), noSeq },
    { name: "P12 TOU-1 upcoming page", sql: listPageSql("upcoming", null, 20), noSeq },
    { name: "P12 TOU-1 finished page (tournaments_finished_idx)", sql: listPageSql("finished", null, 20), noSeq },
    { name: "P12 TOU-2 snapshot (slug key, positions, host)", sql: snapshotSql(b.slug), noSeq },
    { name: "P12 TOU-2 top-board hint (games_tournament_live_idx, rank idx)", sql: topBoardHintSql(b.slug), noSeq },
    { name: "P12 TOU-3 participants page (unique prefix)", sql: participantsPageSql(b.slug, 0, 50, null), noSeq },
    { name: "P12 TOU-6 standings top 50 (tournament_participants_rank_idx)", sql: standingsPageSql(b.slug, 0, 50), noSeq, uses: ["tournament_participants_rank_idx"] },
    { name: "P12 TOU-7 my state", sql: myStateSql(b.slug, b.userId), noSeq },
    { name: "P12 TOU-11m my results (game_players_tournament_idx)", sql: myResultsSql(b.slug, b.userId), noSeq },
    { name: "P12 ME mine (lobby, active, completed)", sql: mineSql(b.userId, ["lobby", "active", "completed"], 20), noSeq, uses: ["tournament_participants_userId_idx"] },
    { name: "P12 TOU-4a join: claim the place (slug key)", sql: joinUpdateSql(b.slug, null, now), noSeq },
    { name: "P12 TOU-4a join: the row and its seed (unique (tournamentId, userId))", sql: joinInsertSql({ userId: b.userId, name: "Explain", now }, 1500, b.tournamentId, 2, "cexplainjoin0000000000001"), noSeq },
    { name: "P12 INT-10 tournament for pairing (slug key)", sql: tournamentForPairingSql(b.slug), noSeq },
    { name: "P12 INT-10 members by ref", sql: pairingMembersSql(b.tournamentId, b.refs), noSeq },
    { name: "P12 INT-10 checks: live games, membership (games_tournament_live_idx)", sql: pairingChecksSql(b.tournamentId, b.userIds, now), noSeq, uses: [LIVE_GAMES_OF_MEMBER] },
    { name: "P12 socket mirror load (tournament_participants_rank_idx)", sql: loadParticipantsSql(b.tournamentId), noSeq },
    { name: "P12 INT-11b final rows", sql: finalRowsSql(b.tournamentId), noSeq },
    { name: "P12 INT-11b freeze ranks", sql: freezeRanksSql(b.tournamentId), noSeq },
    {
      name: "P12 P2 finish with the tournament clause (games_pkey, tournaments_pkey, unique (tournamentId, userId))",
      sql: finishGameSql({ gameId: b.gameId, moves: "e2e4 e7e5", clocksMs: [180000, 180000], plyCount: 2, fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", whiteTimeMs: 180000, blackTimeMs: 180000, method: "resignation", winner: "w", pgn: null, endedAt: now }),
      noSeq,
    },
  ];
}

/** The M12 index names (phase-12 plan 6.2): the "# M12" block of packages/db/prisma/protected-indexes.txt. */
export function p12IndexNames(): string[] {
  return protectedBlock("# M12");
}

/** The M9 index names (phase-09 plan 6.4): the "# M9" block of packages/db/prisma/protected-indexes.txt. */
export function p9IndexNames(): string[] {
  return protectedBlock("# M9");
}

function protectedBlock(header: string): string[] {
  const lines = readFileSync(path.join(ROOT, "packages/db/prisma/protected-indexes.txt"), "utf8").split("\n").map((l) => l.trim());
  const start = lines.findIndex((l) => l.startsWith(header));
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^# M\d/.test(l)) break; // the next migration's block
    if (/^[a-z][a-z0-9_]*$/i.test(l)) out.push(l);
  }
  return out;
}

/** m5c's purge step (packages/db/prisma/migrations/<MIGRATION>): import_purge_bank's statements as written there. */
export const PURGE_BANK_MIGRATION = "20261114000300_m5c_purge_mistake_bank";

/**
 * import_purge_bank's statements (the import purge, one call per batch of ≤ 500 games), verbatim from the migration
 * without their `INTO <variable>`; explain-hot-queries.test.ts checks each still appears there. `purgeBankQueries()`
 * binds the function's variables (`p_user`, `p_games`, `touched`, `gone`) to samples.
 */
export const PURGE_BANK_STATEMENTS: { name: string; sql: string; allowSort?: string[] }[] = [
  {
    name: "PURGE bank 1 the member's occurrences on the batch's games (occurrences pkey, mistakes_pkey, game_players_pkey)",
    sql: `WITH occ AS (
    DELETE FROM mistake_occurrences mo
     USING mistakes m
     WHERE mo."gameId" = ANY (p_games) AND m.id = mo."mistakeId" AND m."userId" = p_user
       AND NOT EXISTS (SELECT 1 FROM game_players gp WHERE gp."gameId" = mo."gameId" AND gp."userId" = p_user)
    RETURNING mo."mistakeId"
  )
  SELECT COALESCE(array_agg(DISTINCT occ."mistakeId"), ARRAY[]::bigint[]) FROM occ`,
  },
  { name: "PURGE bank 2 lock the mistakes (mistakes_pkey)", sql: `SELECT 1 FROM mistakes m WHERE m.id = ANY (touched) ORDER BY m.id FOR UPDATE` },
  {
    name: "PURGE bank 3 mistakes seen nowhere else (mistakes_pkey, mistake_occurrences_mistakeId_idx)",
    sql: `SELECT COALESCE(array_agg(m.id), ARRAY[]::bigint[])
    FROM mistakes m
   WHERE m.id = ANY (touched) AND NOT EXISTS (SELECT 1 FROM mistake_occurrences o WHERE o."mistakeId" = m.id)`,
  },
  {
    name: "PURGE bank 3 their cards, the cards' attempts, bankCount (training_cards_mistakeId_key, attempts by userId, theme_mastery_pkey)",
    sql: `WITH dc AS (
      DELETE FROM training_cards c WHERE c."mistakeId" = ANY (gone) AND c."userId" = p_user
      RETURNING c.id, c.theme, c.deck
    ), da AS (
      DELETE FROM training_attempts a WHERE a."userId" = p_user AND a."cardId" IN (SELECT dc.id FROM dc)
    ), t AS (
      SELECT dc.theme, count(*)::int AS n FROM dc WHERE dc.deck = 'BANK' GROUP BY dc.theme
    )
    UPDATE theme_mastery tm SET "bankCount" = GREATEST(0, tm."bankCount" - t.n)
      FROM t
     WHERE tm."userId" = p_user AND tm.theme = t.theme`,
  },
  { name: "PURGE bank 3 the mistakes (mistakes_pkey)", sql: `DELETE FROM mistakes m WHERE m.id = ANY (gone) AND m."userId" = p_user` },
  {
    name: "PURGE bank 4 recount the kept mistakes (mistakes_pkey, mistake_occurrences_mistakeId_idx)",
    sql: `UPDATE mistakes m
     SET occurrences = (SELECT count(*) FROM mistake_occurrences o WHERE o."mistakeId" = m.id)::smallint,
         "updatedAt" = now()
   WHERE m.id = ANY (touched) AND m."userId" = p_user`,
  },
  {
    // The LATERAL top-1 sorts the occurrences of ONE mistake (a handful: `occurrences` is a smallint count of games).
    name: "PURGE bank 4 re-point the last occurrence (per mistake: occurrences by mistakeId, games_pkey, game_players_pkey)",
    sql: `UPDATE mistakes m
     SET "lastGameId" = l."gameId", "lastPly" = l.ply, "lastPlayedAt" = l."playedAt", "lastOpponentName" = l.opponent,
         "updatedAt" = now()
    FROM mistakes k
    CROSS JOIN LATERAL (
      SELECT o."gameId", o.ply, COALESCE(gp."endedAt", g."completedAt", k."lastPlayedAt") AS "playedAt",
             left(COALESCE(NULLIF(btrim(gp."opponentName"), ''), 'Opponent'), 40) AS opponent
        FROM mistake_occurrences o
        JOIN games g ON g.id = o."gameId"
        LEFT JOIN game_players gp ON gp."gameId" = o."gameId" AND gp."userId" = k."userId"
       WHERE o."mistakeId" = k.id
       ORDER BY 3 DESC, o."gameId" DESC, o.ply DESC
       LIMIT 1
    ) l
   WHERE m.id = k.id AND k.id = ANY (touched) AND k."userId" = p_user
     AND NOT EXISTS (SELECT 1 FROM mistake_occurrences o
                      WHERE o."gameId" = k."lastGameId" AND o.ply = k."lastPly" AND o."mistakeId" = k.id)`,
    allowSort: ["mistake_occurrences", "game_players"],
  },
];

const SAMPLE_IDS = (n: number, from: number) => `ARRAY[${Array.from({ length: n }, (_, i) => from + i).join(",")}]::bigint[]`;

/** PURGE_BANK_STATEMENTS with the function's variables bound: a batch of 500 games, 50 touched and 20 gone mistakes. */
export function purgeBankQueries(): P5HotQuery[] {
  return PURGE_BANK_STATEMENTS.map((s) => ({
    name: s.name,
    allowSort: s.allowSort,
    sql: s.sql
      .replace(/\bp_user\b/g, "1::bigint")
      .replace(/\bp_games\b/g, SAMPLE_IDS(500, 1))
      .replace(/\btouched\b/g, SAMPLE_IDS(50, 1))
      .replace(/\bgone\b/g, SAMPLE_IDS(20, 1)),
  }));
}

type PlanNode = { "Node Type": string; "Relation Name"?: string; "Presorted Key"?: string[]; Plans?: PlanNode[] };

function walk(node: PlanNode, out: { type: string; relations: string[]; presorted: string[] }[]): string[] {
  const below = (node.Plans ?? []).flatMap((child) => walk(child, out));
  const relations = node["Relation Name"] ? [node["Relation Name"], ...below] : below;
  out.push({ type: node["Node Type"], relations, presorted: node["Presorted Key"] ?? [] });
  return relations;
}

/** The plan problems of one P5 query (empty = fine). Exported for the unit test. */
export function p5PlanProblems(plan: PlanNode, q: Pick<P5HotQuery, "tieBreak" | "allowSort" | "noSeq" | "uses">): string[] {
  const nodes: { type: string; relations: string[]; presorted: string[] }[] = [];
  walk(plan, nodes);
  const problems: string[] = [];
  const noSeq: readonly string[] = q.noSeq === P6_SWEEP_NO_SEQ ? [...P6_SWEEP_NO_SEQ, "game_players", "training_cards", "training_attempts"] : [...NO_SEQ, ...(q.noSeq ?? [])];
  const text = JSON.stringify(plan);
  const used = (index: string) => text.includes(`"Index Name":"${index}"`);
  for (const entry of q.uses ?? []) {
    if (typeof entry === "string") {
      if (!used(entry)) problems.push(`does not use ${entry}`);
    } else if (!entry.some((group) => group.every(used))) {
      problems.push(`does not use ${entry.map((g) => g.join(" + ")).join(" or ")}`);
    }
  }
  for (const n of nodes) {
    if (n.type === "Seq Scan" && noSeq.includes(n.relations[0] ?? "")) problems.push(`Seq Scan on ${n.relations[0]}`);
    const sorted = n.relations.filter((r) => NO_SORT.includes(r) && !(q.allowSort ?? []).includes(r));
    if (!sorted.length) continue;
    if (n.type === "Sort") problems.push(`Sort over ${sorted.join(", ")}`);
    if (n.type === "Incremental Sort" && !(q.tieBreak && n.presorted.some((k) => /\bdue\b/.test(k)))) {
      problems.push(`Incremental Sort over ${sorted.join(", ")} (presorted ${n.presorted.join(", ") || "nothing"})`);
    }
  }
  return problems;
}

/** The index names of docs/indexes.json one phase added. */
export function indexNamesOf(phase: "P5" | "P6"): string[] {
  const doc = JSON.parse(readFileSync(path.join(ROOT, "docs/indexes.json"), "utf8")) as { indexes: { name: string; phase?: string }[] };
  return doc.indexes.filter((i) => i.phase === phase).map((i) => i.name);
}

/** The P5 index names of docs/indexes.json. */
export function p5IndexNames(): string[] {
  return indexNamesOf("P5");
}

/** The P6 index names of docs/indexes.json (phase-06 plan §6.5, §9.1: checked before any plan is read). */
export function p6IndexNames(): string[] {
  return indexNamesOf("P6");
}

function localUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const host = new URL(url).hostname;
  if (!LOCAL_HOSTS.has(host)) throw new Error(`refusing to run against ${host}: a local or CI Postgres only`);
  return url;
}

/** The ANALYZE capture of the P10 statements (`--capture-p10 <file.md>`): reads executed, writes planned only. */
async function captureP10(db: ReturnType<typeof createPrismaClient>, out: string): Promise<void> {
  const heavy = await db.$queryRawUnsafe<{ id: bigint; n: number; key: string | null }[]>(
    `SELECT gp."userId" AS id, count(*)::int AS n, u."usernameKey" AS key FROM game_players gp JOIN users u ON u.id = gp."userId"
      WHERE gp."userId" IS NOT NULL GROUP BY gp."userId", u."usernameKey" ORDER BY 2 DESC LIMIT 1`,
  );
  const other = await db.$queryRawUnsafe<{ id: bigint; key: string }[]>(
    `SELECT id, "usernameKey" AS key FROM users WHERE "usernameKey" IS NOT NULL ORDER BY id LIMIT 1`,
  );
  if (!heavy[0] || !other[0]) throw new Error("capture-p10 needs a member with games and one with a username");
  const counts = await db.$queryRawUnsafe<{ t: string; n: number }[]>(
    `SELECT 'users' AS t, count(*)::int AS n FROM users UNION ALL SELECT 'games', count(*)::int FROM games
     UNION ALL SELECT 'game_players', count(*)::int FROM game_players UNION ALL SELECT 'notifications', count(*)::int FROM notifications
     UNION ALL SELECT 'user_settings', count(*)::int FROM user_settings UNION ALL SELECT 'training_cards', count(*)::int FROM training_cards`,
  );
  const binds = { userId: heavy[0].id, otherId: other[0].id === heavy[0].id ? heavy[0].id + 1n : other[0].id, key: heavy[0].key ?? other[0].key };
  const lines = [
    "# Phase 10 query plans (phase-10 plan §9.1)",
    "",
    "Generated by `apps/web/scripts/explain-hot-queries.ts --capture-p10` (the statements come from the product's own",
    "builders, `p10HotQueries()`). `EXPLAIN (ANALYZE, BUFFERS)` for the reads; the writes (prefs PATCH, the drain claim, the",
    "budget reservation, the locked export check) are planned only (`EXPLAIN`), never executed. Natural plans: no planner",
    "switch. The CI gate (`ci.yml` \"P5 hot-query gate\", the same script without the flag) plans every statement with",
    "`enable_seqscan` and `enable_sort` off and fails on a Seq Scan over a P10 table or `game_players`.",
    "",
    `Database: a local Docker Postgres 17 of the stage-A harness (never Neon). Member: the one with the most \`game_players\` rows (${heavy[0].n}).`,
    "",
    "| Table | Rows |",
    "|---|---|",
    ...counts.map((c) => `| ${c.t} | ${c.n} |`),
    "",
    "Stage B re-captures on the dev branch's perf data (`--scale 100`, data-model §13.6) and replaces this file.",
    "",
  ];
  for (const q of await p10HotQueries(binds)) {
    const text = typeof q.sql === "string" ? q.sql : q.sql.text;
    const values = typeof q.sql === "string" ? [] : [...q.sql.values];
    // The repo's SQL writes keywords upper case: any UPDATE / INSERT INTO / DELETE FROM / FOR UPDATE is a write.
    const write = /\b(UPDATE|INSERT INTO|DELETE FROM)\b/.test(text);
    const rows = await db.$transaction(async (tx) => {
      const r = await tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN ${write ? "" : "(ANALYZE, BUFFERS) "}${text}`, ...values);
      return r.map((x) => x["QUERY PLAN"]);
    });
    lines.push(`## ${q.name}`, "", write ? "_Planned only (a write)._" : "_ANALYZE, BUFFERS._", "", "```", ...rows, "```", "");
  }
  writeFileSync(out, lines.join("\n"));
  console.log(`P10 plans: ${out}`);
}

/**
 * The ANALYZE capture of the P12 statements (`--capture-p12 <file.md>`, phase-12 plan §9.2 → perf/explain/phase-12.md):
 * binds from the database's largest arena (by participants) and one of its games; reads executed, writes planned only.
 * Acceptance: no Seq Scan on `tournament_participants` or `games`; the standings top 50 executes in < 1 ms.
 */
async function captureP12(db: ReturnType<typeof createPrismaClient>, out: string): Promise<void> {
  const top = await db.$queryRawUnsafe<{ id: bigint; slug: string; n: number }[]>(
    `SELECT t.id, t.slug, count(p.id)::int AS n FROM tournaments t JOIN tournament_participants p ON p."tournamentId" = t.id
      WHERE t.slug IS NOT NULL GROUP BY t.id ORDER BY 3 DESC, t.id LIMIT 1`,
  );
  if (!top[0]) throw new Error("capture-p12 needs a tournament with participants");
  const members = await db.$queryRawUnsafe<{ userId: bigint; ref: string }[]>(
    `SELECT p."userId", u."referenceId" AS ref FROM tournament_participants p JOIN users u ON u.id = p."userId"
      WHERE p."tournamentId" = $1::bigint AND p."userId" IS NOT NULL ORDER BY p.score DESC, p.id LIMIT 2`,
    top[0].id,
  );
  const game = await db.$queryRawUnsafe<{ id: bigint }[]>(`SELECT id FROM games WHERE "tournamentId" IS NOT NULL ORDER BY id DESC LIMIT 1`);
  if (members.length < 2 || !game[0]) throw new Error("capture-p12 needs two participants and one tournament game");
  const counts = await db.$queryRawUnsafe<{ t: string; n: number }[]>(
    `SELECT 'tournaments' AS t, count(*)::int AS n FROM tournaments UNION ALL SELECT 'tournament_participants', count(*)::int FROM tournament_participants
     UNION ALL SELECT 'tournament_positions', count(*)::int FROM tournament_positions UNION ALL SELECT 'games', count(*)::int FROM games
     UNION ALL SELECT 'games (tournament)', count(*)::int FROM games WHERE "tournamentId" IS NOT NULL
     UNION ALL SELECT 'game_players', count(*)::int FROM game_players UNION ALL SELECT 'users', count(*)::int FROM users`,
  );
  const binds: P12Binds = {
    slug: top[0].slug,
    tournamentId: top[0].id,
    userId: members[0]!.userId,
    userIds: [members[0]!.userId, members[1]!.userId],
    refs: [members[0]!.ref, members[1]!.ref],
    gameId: game[0].id,
  };
  const lines = [
    "# Phase 12 query plans (phase-12 plan §9.2 \"Query plan checks\")",
    "",
    "Generated by `apps/web/scripts/explain-hot-queries.ts --capture-p12` (the statements come from the product's own",
    "builders, `p12HotQueries()`). `EXPLAIN (ANALYZE, BUFFERS)` for the reads; the writes (the join claim and insert, the",
    "finish, the rank freeze) are planned only (`EXPLAIN`), never executed. Natural plans: no planner switch. The CI gate",
    "(`ci.yml` \"P5 hot-query gate\", the same script without the flag) plans every statement with `enable_seqscan` and",
    "`enable_sort` off and fails on a Seq Scan over a tournament table or `games`.",
    "",
    `Database: a local Docker Postgres 17 of the stage-A harness (never Neon). Arena: the one with the most participants (${top[0].n}).`,
    "",
    "| Table | Rows |",
    "|---|---|",
    ...counts.map((c) => `| ${c.t} | ${c.n} |`),
    "",
    "Stage B re-captures on the dev branch's perf data (`--scale 100` plus 200 arenas of 256 players, data-model §13.6)",
    "and replaces this file.",
    "",
  ];
  const seqOn: string[] = [];
  for (const q of await p12HotQueries(binds)) {
    const text = typeof q.sql === "string" ? q.sql : q.sql.text;
    const values = typeof q.sql === "string" ? [] : [...q.sql.values];
    const write = /\b(UPDATE|INSERT INTO|DELETE FROM)\b/.test(text);
    const rows = await db.$transaction(async (tx) => {
      const r = await tx.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(`EXPLAIN ${write ? "" : "(ANALYZE, BUFFERS) "}${text}`, ...values);
      return r.map((x) => x["QUERY PLAN"]);
    });
    for (const t of ["tournament_participants", "games"]) if (rows.some((l) => new RegExp(`Seq Scan on ${t}\\b`).test(l))) seqOn.push(`${q.name}: ${t}`);
    lines.push(`## ${q.name}`, "", write ? "_Planned only (a write)._" : "_ANALYZE, BUFFERS._", "", "```", ...rows, "```", "");
  }
  lines.splice(lines.indexOf("Stage B re-captures on the dev branch's perf data (`--scale 100` plus 200 arenas of 256 players, data-model §13.6)"), 0,
    `Seq Scan on tournament_participants or games in these natural plans: ${seqOn.length ? seqOn.join("; ") : "none"}.`, "");
  writeFileSync(out, lines.join("\n"));
  console.log(`P12 plans: ${out}${seqOn.length ? ` (Seq Scan: ${seqOn.join("; ")})` : ""}`);
}

async function main(argv: readonly string[]): Promise<number> {
  let url: string;
  try {
    url = localUrl();
  } catch (err) {
    console.error(`explain-hot-queries (P5): ${(err as Error).message}`);
    return 2;
  }
  const db = createPrismaClient({ datasourceUrl: url });
  let failed = false;
  try {
    const capture12 = argv.indexOf("--capture-p12");
    if (capture12 >= 0) {
      await captureP12(db, path.resolve(argv[capture12 + 1] ?? path.join(ROOT, "perf/explain/phase-12.md")));
      return 0;
    }
    const capture = argv.indexOf("--capture-p10");
    if (capture >= 0) {
      await captureP10(db, path.resolve(argv[capture + 1] ?? path.join(ROOT, "docs/perf/p10-plans.md")));
      return 0;
    }
    const rows = await db.$queryRawUnsafe<{ n: string }[]>(`SELECT indexname AS n FROM pg_indexes WHERE schemaname = 'public'`);
    const have = new Set(rows.map((r) => r.n));
    for (const [phase, names] of [["P5", p5IndexNames()], ["P6", p6IndexNames()]] as const) {
      const missing = names.filter((n) => !have.has(n));
      for (const n of missing) console.error(`MISSING index ${n} (docs/indexes.json, phase ${phase})`);
      if (missing.length || names.length === 0) failed = true;
      else console.log(`${phase} indexes: ${names.length} listed, all present`);
    }
    const p9 = p9IndexNames();
    const missingP9 = p9.filter((n) => !have.has(n));
    for (const n of missingP9) console.error(`MISSING index ${n} (protected-indexes.txt, M9)`);
    if (missingP9.length || p9.length === 0) failed = true;
    else console.log(`P9 indexes: ${p9.length} listed, all present`);
    const p10 = p10IndexNames();
    const missingP10 = p10.filter((n) => !have.has(n));
    for (const n of missingP10) console.error(`MISSING index ${n} (protected-indexes.txt, M10)`);
    if (missingP10.length || p10.length === 0) failed = true;
    else console.log(`P10 indexes: ${p10.length} listed, all present`);
    const p12 = p12IndexNames();
    const missingP12 = p12.filter((n) => !have.has(n));
    for (const n of missingP12) console.error(`MISSING index ${n} (protected-indexes.txt, M12)`);
    if (missingP12.length || p12.length === 0) failed = true;
    else console.log(`P12 indexes: ${p12.length} listed, all present`);
    if (argv.includes("--check-indexes")) return failed ? 1 : 0;

    for (const q of [...p5HotQueries(), ...p6HotQueries(), ...p9HotQueries(), ...(await p10HotQueries()), ...(await p11HotQueries()), ...(await p12HotQueries())]) {
      const plan = await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
        await tx.$executeRawUnsafe("SET LOCAL enable_sort = off");
        type Explained = { "QUERY PLAN": [{ Plan: PlanNode }] }[];
        const r =
          typeof q.sql === "string"
            ? await tx.$queryRawUnsafe<Explained>(`EXPLAIN (FORMAT JSON) ${q.sql}`)
            : await tx.$queryRawUnsafe<Explained>(`EXPLAIN (FORMAT JSON) ${q.sql.text}`, ...q.sql.values);
        return r[0]!["QUERY PLAN"][0].Plan;
      });
      const problems = p5PlanProblems(plan, q);
      if (problems.length) {
        failed = true;
        console.error(`FAIL ${q.name}: ${problems.join("; ")}`);
      } else console.log(`ok   ${q.name}`);
    }
  } catch (err) {
    console.error(`explain-hot-queries (P5): ${(err as Error).message}`);
    return 2;
  } finally {
    await db.$disconnect();
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
