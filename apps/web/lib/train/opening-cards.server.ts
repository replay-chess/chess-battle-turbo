// The opening deck (phase-08 plan D8-10, §7.3 LRN-3, §8.8 "Card creation and review", §4 S11/S15).
//
// `saveOpeningDrill(viewer, slug, body, now)` is LRN-3 `POST /api/learn/openings/{slug}/drill`: a finished line drill
// becomes (or reviews) the member's OPENING card. The domain rules are TRN's (`gradeOpeningDrill`: GOOD for a clean run,
// HARD with a mistake or a hint; no card → create it and grade it; due → a review; not due → practice, logged only).
// Statements (§9.1 budget ≤ 6): the opening's id (1), the member's attempts lock (2: P5's W1 lock, so a drill and an
// attempts batch never race on the streak or the card), the locked read (3: profile, card, duplicate, day rows), the
// write (4: card insert or update, the attempt, the training day and the streak, one statement). A member's very first
// training write adds P5's profile seed (+2, once). Idempotency is natural: `training_attempts."clientAttemptId"` is
// unique, and a replay answers the card as it stands with the first send's `created` / `rescheduled`.
// The bank cap is never touched (rct-b D6): opening lines are not BANK cards and add nothing to `bankReviewed`.
//
// The OPENINGS session (S15) reads through `openingSessionCardsSql` (the due cards, `training_cards_userId_deck_due_idx`)
// and `openingDrillsFor` (the drill script of each card's opening, from the cached catalogue volumes: one statement
// for the slugs, none for the scripts once warm). `opening_card_saved` is sent from `after()` with posthog-node.
import "server-only";
import { Prisma } from "@repo/db";
import { DRILL_MIN_PLIES, type DrillCompleteBody, type DrillCompleteOut, type OpeningDrill } from "@repo/contracts/http/learn";
import { learnServerEvents } from "@repo/analytics";
import { DEFAULT_DAY_START_HOUR, DEFAULT_RELEASE_HOUR } from "@repo/chess-training/constants";
import { addDaysToKey, dayAnchorOf, dayKey, trainingDayAt } from "@repo/chess-training/day";
import { openingItemKey } from "@repo/chess-training/items";
import { openingDueLabel } from "@repo/chess-training/opening/due-label";
import { gradeOpeningDrill, openingCardSeed, type DrillGrading } from "@repo/chess-training/opening/grade";
import { applyStreak, type StreakState } from "@repo/chess-training/streak";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import type { Viewer } from "@/lib/auth/viewer";
import { getDrill } from "@/lib/data/catalog/drill";
import { getFlags } from "@/lib/flags";
import { timeZoneOf } from "./day.server";
import { asDate, at, dayParam, LOCK_TRAIN_ATTEMPTS, memberLockSql, NOW_UTC, num, trainDeps, type TrainDb, type TrainDeps } from "./db.server";
import { CARD_COLUMNS, MISTAKE_COLUMNS, cardRowOf, gradeDb, type CardRowDb } from "./dto.server";
import { defaultProfile, insertProfileSql, ratingsSql, seedOf, type RatingSource } from "./profile.server";

const DAY_MS = 86_400_000;
/** P5's accepted `reviewedAt` window (attempts.server.ts `clampReviewedAt`): [now − 7 d, now + 5 min]. */
const REVIEWED_AT_PAST_MS = 7 * DAY_MS;
const REVIEWED_AT_FUTURE_MS = 5 * 60_000;

/** The client's clock, clamped to P5's window (a drill finished offline days ago keeps its day; never the future). */
export function drillReviewedAt(reviewedAt: string, now: Date): Date {
  const t = Date.parse(reviewedAt);
  const lo = now.getTime() - REVIEWED_AT_PAST_MS;
  const hi = now.getTime() + REVIEWED_AT_FUTURE_MS;
  return new Date(Math.min(hi, Math.max(lo, Number.isFinite(t) ? t : now.getTime())));
}

export type OpeningCardSaved = { slug: string; created: boolean; rescheduled: boolean; grade: "good" | "hard" };
export type SaveDrillResult = DrillCompleteOut & { event: OpeningCardSaved };

// ── Statements ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Statement 1: the active opening behind a drill (the volumes carry the slug and the ref, not the id). */
export function openingIdSql(slug: string): Prisma.Sql {
  return Prisma.sql`SELECT id FROM openings WHERE slug = ${slug} AND "isActive"`;
}

type ReadRow = {
  profile: { dayStartHour: number; releaseHour: number; dayStreak: number; dayStreakBest: number; lastActiveDay: string | null } | null;
  card: (Omit<CardRowDb, "cardId"> & { cardId: string }) | null;
  dup: { userId: string; grade: string | null; first: boolean } | null;
  days: { day: string; timeZone: string | null; dayStartHour: number | null }[];
};

/**
 * Statement 3 (under the member lock): the profile (locked), the card (locked, by the unique `(userId, itemKey)`), the
 * attempt already stored under this `clientAttemptId` (any member: the id is globally unique) with whether it was the
 * card's first attempt, and the day rows around the attempt's day (the zone each day was opened in, P5-FX-15).
 */
export function drillReadSql(userId: bigint, itemKey: string, clientAttemptId: string, around: string): Prisma.Sql {
  return Prisma.sql`WITH p AS (
      SELECT "dayStartHour", "releaseHour", "dayStreak", "dayStreakBest", to_char("lastActiveDay", 'YYYY-MM-DD') AS "lastActiveDay"
        FROM training_profiles WHERE "userId" = ${userId} FOR UPDATE
    ), c AS (
      SELECT ${CARD_COLUMNS} FROM training_cards c WHERE c."userId" = ${userId} AND c."itemKey" = ${itemKey} FOR UPDATE OF c
    )
    SELECT (SELECT row_to_json(p) FROM p) AS profile,
      (SELECT to_jsonb(c) || jsonb_build_object('cardId', c."cardId"::text) FROM c) AS card,
      (SELECT json_build_object('userId', a."userId"::text, 'grade', a.grade::text,
          'first', NOT EXISTS (SELECT 1 FROM training_attempts b WHERE b."userId" = a."userId" AND b."cardId" = a."cardId" AND b.id < a.id))
        FROM training_attempts a WHERE a."clientAttemptId" = ${clientAttemptId}::uuid) AS dup,
      (SELECT COALESCE(json_agg(d ORDER BY d.day), '[]'::json) FROM (
        SELECT to_char(day, 'YYYY-MM-DD') AS day, "timeZone", "dayStartHour" FROM training_days
         WHERE "userId" = ${userId} AND day >= ${dayParam(addDaysToKey(around, -2))} AND day <= ${dayParam(addDaysToKey(around, 2))}) d) AS days`;
}

/** The FSRS columns of a card after a grade (`Scheduled.card` + mastery), as the write statement takes them. */
type CardWrite = {
  due: Date;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
  state: string;
  lastReview: Date | null;
  mastery: number;
};

export type DrillWrite = {
  /** Create the card (no card existed). */
  create: { itemKey: string; openingId: bigint; fen: string; solution: string; orient: string; theme: string; card: CardWrite } | null;
  /** Review an existing card (it was due); `repsBefore` guards against a concurrent grade. */
  update: { cardId: bigint; repsBefore: number; card: CardWrite } | null;
  /** The existing card's id when it is not rescheduled (practice); null when created. */
  cardId: bigint | null;
  attempt: {
    clientAttemptId: string;
    firstTry: boolean;
    hintsUsed: number;
    wrongTries: number;
    solutionShown: boolean;
    timeMs: number;
    grade: "good" | "hard" | null;
    suggestedGrade: "good" | "hard";
    after: CardWrite | null;
    reviewedAt: Date;
  };
  day: { key: string; timeZone: string; dayStartHour: number; activeMs: number; streak: StreakState };
};

const cardCols = (c: CardWrite) =>
  Prisma.sql`${at(c.due)}, ${c.stability}::real, ${c.difficulty}::real, ${c.elapsedDays}::smallint, ${c.scheduledDays}::smallint,
    ${c.learningSteps}::smallint, ${c.reps}::smallint, ${c.lapses}::smallint, ${c.state}::"CardState",
    ${c.lastReview ? at(c.lastReview) : Prisma.sql`NULL::timestamp`}, ${c.mastery}::smallint`;

/**
 * Statement 4: the card (insert or update), the attempt row with P5's columns, the training day (`activeMs`, the zone
 * the day was opened in) and the day streak; one statement of data-modifying CTEs. Counts come back so the caller can
 * refuse (and roll back) a write that lost a race.
 */
export function drillWriteSql(userId: bigint, w: DrillWrite): Prisma.Sql {
  const a = w.attempt;
  const after = a.after;
  const nc = w.create
    ? Prisma.sql`INSERT INTO training_cards ("userId", deck, kind, "itemKey", "openingId", fen, solution, orient, theme, due, stability,
          difficulty, "elapsedDays", "scheduledDays", "learningSteps", reps, lapses, state, "lastReview", mastery, "createdAt", "updatedAt")
        VALUES (${userId}, 'OPENING', 'OPENING_LINE', ${w.create.itemKey}, ${w.create.openingId}, ${w.create.fen}, ${w.create.solution},
          ${w.create.orient}, ${w.create.theme}, ${cardCols(w.create.card)}, ${NOW_UTC}, ${NOW_UTC})
        ON CONFLICT ("userId", "itemKey") DO NOTHING RETURNING id`
    : Prisma.sql`SELECT NULL::bigint AS id WHERE false`;
  const cu = w.update
    ? Prisma.sql`UPDATE training_cards SET due = ${at(w.update.card.due)}, stability = ${w.update.card.stability}::real,
          difficulty = ${w.update.card.difficulty}::real, "elapsedDays" = ${w.update.card.elapsedDays}::smallint,
          "scheduledDays" = ${w.update.card.scheduledDays}::smallint, "learningSteps" = ${w.update.card.learningSteps}::smallint,
          reps = ${w.update.card.reps}::smallint, lapses = ${w.update.card.lapses}::smallint, state = ${w.update.card.state}::"CardState",
          "lastReview" = ${w.update.card.lastReview ? at(w.update.card.lastReview) : Prisma.sql`NULL::timestamp`},
          mastery = ${w.update.card.mastery}::smallint, "updatedAt" = ${NOW_UTC}
        WHERE id = ${w.update.cardId} AND "userId" = ${userId} AND reps = ${w.update.repsBefore} RETURNING id`
    : Prisma.sql`SELECT NULL::bigint AS id WHERE false`;
  const cardId = w.update ? Prisma.sql`${w.update.cardId}::bigint` : w.cardId !== null ? Prisma.sql`${w.cardId}::bigint` : Prisma.sql`(SELECT id FROM nc)`;
  const d = w.day;
  return Prisma.sql`WITH nc AS (${nc}), cu AS (${cu}), ta AS (
      INSERT INTO training_attempts ("clientAttemptId", "userId", "cardId", "sessionId", "itemId", deck, kind, "puzzleId", "puzzleRating",
          theme, solved, "firstTry", "hintsUsed", "wrongTries", "wrongMoves", "solutionShown", "timeMs", grade, "suggestedGrade", state,
          stability, difficulty, "elapsedDays", "scheduledDays", "ratingBefore", "ratingAfter", "reviewedAt")
      VALUES (${a.clientAttemptId}::uuid, ${userId}, ${cardId}, NULL, NULL, 'OPENING', 'OPENING_LINE', NULL, NULL, 'opening', true,
          ${a.firstTry}, ${a.hintsUsed}::smallint, ${a.wrongTries}::smallint, NULL, ${a.solutionShown}, ${a.timeMs},
          ${a.grade ? Prisma.sql`${gradeDb(a.grade)}::"FsrsGrade"` : Prisma.sql`NULL::"FsrsGrade"`}, ${gradeDb(a.suggestedGrade)}::"FsrsGrade",
          ${after ? Prisma.sql`${after.state}::"CardState"` : Prisma.sql`NULL::"CardState"`}, ${after ? after.stability : null}::real,
          ${after ? after.difficulty : null}::real, ${after ? after.elapsedDays : null}::smallint, ${after ? after.scheduledDays : null}::smallint,
          NULL, NULL, ${at(a.reviewedAt)})
      ON CONFLICT ("clientAttemptId") DO NOTHING
      RETURNING 1
    ), td AS (
      INSERT INTO training_days ("userId", day, "activeMs", "timeZone", "dayStartHour", "updatedAt")
      VALUES (${userId}, ${dayParam(d.key)}, ${d.activeMs}, ${d.timeZone}, ${d.dayStartHour}::smallint, ${NOW_UTC})
      ON CONFLICT ("userId", day) DO UPDATE SET "activeMs" = training_days."activeMs" + EXCLUDED."activeMs", "updatedAt" = ${NOW_UTC}
      RETURNING 1
    ), tp AS (
      UPDATE training_profiles SET "dayStreak" = ${d.streak.dayStreak}::smallint,
          "dayStreakBest" = GREATEST("dayStreakBest", ${d.streak.dayStreakBest}::smallint),
          "lastActiveDay" = ${d.streak.lastActiveDay ? dayParam(d.streak.lastActiveDay) : Prisma.sql`NULL::date`}, "updatedAt" = ${NOW_UTC}
       WHERE "userId" = ${userId}
      RETURNING 1
    )
    SELECT (SELECT id::text FROM nc) AS "createdId", (SELECT count(*) FROM cu)::int AS updated, (SELECT count(*) FROM ta)::int AS attempts,
      (SELECT count(*) FROM td)::int AS days, (SELECT count(*) FROM tp)::int AS profiles`;
}

// ── Pure core ─────────────────────────────────────────────────────────────────────────────────────────────────────

const parseJson = <T>(v: unknown): T => (typeof v === "string" ? (JSON.parse(v) as T) : (v as T));

function cardWriteOf(g: DrillGrading): CardWrite | null {
  if (!g.scheduled) return null;
  const c = g.scheduled.card;
  return {
    due: c.due,
    stability: c.stability,
    difficulty: c.difficulty,
    elapsedDays: c.elapsedDays,
    scheduledDays: c.scheduledDays,
    learningSteps: c.learningSteps,
    reps: c.reps,
    lapses: c.lapses,
    state: c.state,
    lastReview: c.lastReview,
    mastery: g.scheduled.mastery,
  };
}

/**
 * The write of one drill run (pure): the card to create or review (or none, for practice), the attempt row and the
 * day. `card` is the member's stored OPENING card for the opening, or null.
 */
export function planDrillWrite(i: {
  card: CardRowDb | null;
  openingId: bigint;
  drill: Pick<OpeningDrill, "plies" | "userColor">;
  body: Pick<DrillCompleteBody, "clientAttemptId" | "mistakes" | "hintsUsed" | "timeMs">;
  reviewedAt: Date;
  prefs: { timeZone: string; releaseHour: number; dayStartHour: number };
  day: { key: string; timeZone: string; dayStartHour: number; streak: StreakState };
}): { write: DrillWrite; grading: DrillGrading; itemKey: string } {
  const seed = openingCardSeed({ openingId: i.openingId, lineUcis: i.drill.plies.uci, userColor: i.drill.userColor });
  const stored = i.card ? { ...cardRowOf(i.card), suspendedUntil: asDate(i.card.suspendedUntil) } : null;
  const grading = gradeOpeningDrill({
    card: stored,
    itemKey: seed.itemKey,
    outcome: { mistakes: i.body.mistakes, hintsUsed: i.body.hintsUsed },
    now: i.reviewedAt,
    prefs: i.prefs,
  });
  const after = cardWriteOf(grading);
  const write: DrillWrite = {
    create:
      grading.created && after
        ? { itemKey: seed.itemKey, openingId: seed.openingId, fen: seed.fen, solution: seed.solution, orient: seed.orient, theme: seed.theme, card: after }
        : null,
    update: !grading.created && grading.rescheduled && after && i.card ? { cardId: BigInt(i.card.cardId), repsBefore: num(i.card.reps), card: after } : null,
    cardId: i.card ? BigInt(i.card.cardId) : null,
    attempt: {
      clientAttemptId: i.body.clientAttemptId,
      firstTry: grading.attempt.firstTry,
      hintsUsed: grading.attempt.hintsUsed,
      wrongTries: grading.attempt.wrongTries,
      solutionShown: grading.attempt.solutionShown,
      timeMs: i.body.timeMs,
      grade: grading.attempt.grade,
      suggestedGrade: grading.attempt.suggestedGrade,
      after,
      reviewedAt: i.reviewedAt,
    },
    day: { ...i.day, activeMs: i.body.timeMs, streak: applyStreak(i.day.streak, i.day.key) },
  };
  return { write, grading, itemKey: seed.itemKey };
}

// ── LRN-3 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** `learn.drill.schedule` span (phase-08 plan §10.2) around the work below. */
export async function saveOpeningDrill(viewer: Pick<Viewer, "id" | "ref" | "onboarding" | "user">, slug: string, body: DrillCompleteBody, now: Date, deps: TrainDeps = trainDeps()): Promise<SaveDrillResult> {
  return getRouteDeps().telemetry.startSpan("learn.drill.schedule", { slug }, () => saveOpeningDrillUnspanned(viewer, slug, body, now, deps));
}

/**
 * LRN-3. 404 for an unknown or inactive opening, 409 `conflict {reason: drill_not_available}` for a line shorter than
 * DRILL_MIN_PLIES, 400 `validation_failed` when the `clientAttemptId` belongs to another member. The membership (402)
 * and the `learn-v3` gate (404) are the route's.
 */
async function saveOpeningDrillUnspanned(
  viewer: Pick<Viewer, "id" | "ref" | "onboarding" | "user">,
  slug: string,
  body: DrillCompleteBody,
  now: Date,
  deps: TrainDeps = trainDeps(),
): Promise<SaveDrillResult> {
  const drill = await getDrill(slug);
  if (!drill) throw new ApiError("not_found");
  if (drill.plies.uci.length < DRILL_MIN_PLIES) throw new ApiError("conflict", { details: { reason: "drill_not_available" } });
  const ids = await deps.db.$queryRaw<{ id: bigint }[]>(openingIdSql(slug));
  const openingId = ids[0]?.id;
  if (openingId === undefined) throw new ApiError("not_found");
  const itemKey = openingItemKey(openingId);
  const userId = viewer.id;
  const tz = timeZoneOf(viewer);
  const reviewedAt = drillReviewedAt(body.reviewedAt, now);

  return deps.tx(async (db) => {
    await db.$queryRaw(memberLockSql(LOCK_TRAIN_ATTEMPTS, userId));
    const read = async () =>
      (await db.$queryRaw<Record<string, unknown>[]>(drillReadSql(userId, itemKey, body.clientAttemptId, dayKey(reviewedAt, tz, DEFAULT_DAY_START_HOUR))))[0]!;
    let raw = await read();
    const dup = parseJson<ReadRow["dup"]>(raw.dup);
    if (dup && dup.userId !== String(userId)) {
      throw new ApiError("validation_failed", { fields: { clientAttemptId: "already used" } });
    }
    let profile = parseJson<ReadRow["profile"]>(raw.profile);
    const cardOf = (r: Record<string, unknown>): CardRowDb | null => {
      const c = parseJson<ReadRow["card"]>(r.card);
      return c ? ({ ...c, cardId: BigInt(c.cardId) } as CardRowDb) : null;
    };
    const dsh = profile ? num(profile.dayStartHour) : DEFAULT_DAY_START_HOUR;
    if (dup) {
      // A replay (the outbox, a retry after a lost answer): the card as it stands, the first send's flags, nothing written.
      const card = cardOf(raw);
      if (!card) throw new ApiError("not_found");
      const due = asDate(card.due)!;
      const grade = dup.grade ? (dup.grade.toLowerCase() as "good" | "hard") : null;
      const event = { slug, created: dup.first && grade !== null, rescheduled: grade !== null, grade: grade ?? (body.mistakes === 0 && body.hintsUsed === 0 ? "good" : "hard") } as const;
      return {
        card: { ref: card.itemKey, due: due.toISOString(), dueLabel: openingDueLabel(due, now, tz, { dayStartHour: dsh }), created: event.created, rescheduled: event.rescheduled },
        event,
      };
    }
    if (!profile) {
      // A member's first training write: P5's profile row with its rating seed, then the read again (locked).
      const accounts = await db.$queryRaw<RatingSource[]>(ratingsSql(userId));
      await db.$executeRaw(insertProfileSql(userId, defaultProfile(seedOf(viewer, accounts))));
      raw = await read();
      profile = parseJson<ReadRow["profile"]>(raw.profile);
    }
    const days = parseJson<ReadRow["days"]>(raw.days);
    const anchor = dayAnchorOf(days);
    const releaseHour = profile ? num(profile.releaseHour) : DEFAULT_RELEASE_HOUR;
    const window = trainingDayAt(reviewedAt, tz, dsh, anchor);
    const zone = anchor && window.key < anchor.day ? anchor : { timeZone: tz, dayStartHour: dsh };
    const card = cardOf(raw);
    const { write, grading } = planDrillWrite({
      card,
      openingId,
      drill,
      body,
      reviewedAt,
      prefs: { timeZone: tz, releaseHour, dayStartHour: dsh },
      day: {
        key: window.key,
        timeZone: zone.timeZone,
        dayStartHour: zone.dayStartHour,
        streak: { dayStreak: num(profile?.dayStreak), dayStreakBest: num(profile?.dayStreakBest), lastActiveDay: profile?.lastActiveDay ?? null },
      },
    });
    const out = (await db.$queryRaw<{ createdId: string | null; updated: number; attempts: number }[]>(drillWriteSql(userId, write)))[0]!;
    // Under the member lock nothing else writes this card or this attempt id: a miss is a bug, never applied half.
    if (num(out.attempts) !== 1 || (write.create && !out.createdId) || (write.update && num(out.updated) !== 1)) {
      throw new ApiError("internal", { message: "opening drill write lost a race" });
    }
    const event: OpeningCardSaved = { slug, created: grading.created, rescheduled: grading.rescheduled, grade: grading.grade };
    return {
      card: {
        ref: itemKey,
        due: grading.due.toISOString(),
        dueLabel: openingDueLabel(grading.due, now, tz, { dayStartHour: dsh }),
        created: grading.created,
        rescheduled: grading.rescheduled,
      },
      event,
    };
  });
}

// ── The OPENINGS session (S15) ────────────────────────────────────────────────────────────────────────────────────

/** `SessionKind.OPENINGS` is created only behind `learn-v3` (signatures §0; M8b ships one release before the first). */
export async function openingsOn(viewer: NonNullable<Parameters<typeof getFlags>[0]>): Promise<boolean> {
  return (await getFlags(viewer))["learn-v3"] === true;
}

/** The member's OPENING cards due at `now` (not skipped), oldest due first, at most `limit` (plan §8.8). */
export function openingSessionCardsSql(userId: bigint, now: Date, limit: number): Prisma.Sql {
  const NOW = at(now);
  return Prisma.sql`SELECT ${CARD_COLUMNS}, ${MISTAKE_COLUMNS} FROM training_cards c
    LEFT JOIN mistakes m ON m.id = c."mistakeId" LEFT JOIN games g ON g.id = m."lastGameId"
    WHERE c."userId" = ${userId} AND c.deck = 'OPENING' AND c.due <= ${NOW} AND (c."suspendedUntil" IS NULL OR c."suspendedUntil" <= ${NOW})
    ORDER BY c.due, c."itemKey" LIMIT ${limit}`;
}

/** The slug of each OPENING card's opening (one statement, by the cards' keys). */
export function openingSlugsSql(userId: bigint, keys: readonly string[]): Prisma.Sql {
  return Prisma.sql`SELECT c."itemKey", o.slug FROM training_cards c JOIN openings o ON o.id = c."openingId"
    WHERE c."userId" = ${userId} AND c."itemKey" = ANY(${keys as string[]}::text[]) AND c.deck = 'OPENING'`;
}

/**
 * The drill script of each OPENING card among `cards` (itemKey → drill). No statement when there is none; otherwise
 * one for the slugs, and the scripts from the cached volumes. A card whose opening is gone or no longer drillable is
 * left out (the runner drops its item).
 */
export async function openingDrillsFor(db: TrainDb, userId: bigint, cards: Iterable<Pick<CardRowDb, "itemKey" | "deck">>): Promise<Map<string, OpeningDrill>> {
  const keys = [...cards].filter((c) => c.deck === "OPENING").map((c) => c.itemKey);
  const out = new Map<string, OpeningDrill>();
  if (keys.length === 0) return out;
  const rows = await db.$queryRaw<{ itemKey: string; slug: string | null }[]>(openingSlugsSql(userId, keys));
  await Promise.all(
    rows.map(async (r) => {
      if (!r.slug) return;
      const drill = await getDrill(r.slug);
      if (drill && drill.plies.uci.length >= DRILL_MIN_PLIES) out.set(r.itemKey, drill);
    }),
  );
  return out;
}

// ── `opening_card_saved` (server, posthog-node; validated against the registry first) ─────────────────────────────

type Capturer = { capture(e: { distinctId: string; event: string; properties: Record<string, unknown> }): void; flush(): Promise<void> };
export type OpeningEventSink = (event: "opening_card_saved", properties: Record<string, unknown>, distinctId: string) => void;

let capturer: Capturer | null | undefined;
let sink: OpeningEventSink | null = null;

/** Test seam: records events instead of sending them; returns a restore function. */
export function setOpeningEventSink(next: OpeningEventSink | null): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

async function getCapturer(): Promise<Capturer | null> {
  if (capturer !== undefined) return capturer;
  const key = process.env.POSTHOG_PROJECT_KEY || process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) {
    capturer = null;
    return capturer;
  }
  const { PostHog } = await import("posthog-node");
  capturer = new PostHog(key, { host: process.env.POSTHOG_HOST || "https://us.i.posthog.com", flushAt: 1, flushInterval: 0, disableGeoip: true });
  return capturer;
}

function appEnv(): "local" | "dev" | "test" | "production" {
  const env = process.env.NEXT_PUBLIC_APP_ENV;
  return env === "dev" || env === "test" || env === "production" ? env : "local";
}

/** Sends `opening_card_saved`. Call it inside `after()`. Never throws; props that fail the registry are dropped. */
export async function captureOpeningCardSaved(props: OpeningCardSaved, distinctId: string): Promise<void> {
  try {
    const parsed = learnServerEvents.opening_card_saved.safeParse(props);
    if (!parsed.success) return;
    const properties = { ...parsed.data, app_env: appEnv() };
    if (sink) {
      sink("opening_card_saved", properties, distinctId);
      return;
    }
    const client = await getCapturer();
    client?.capture({ distinctId, event: "opening_card_saved", properties });
    await client?.flush();
  } catch {
    // Telemetry never fails a drill save.
  }
}
