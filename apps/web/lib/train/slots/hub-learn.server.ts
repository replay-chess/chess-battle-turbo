// The Train hub's two Learn rows (phase-08 plan §4 S13 L1, L5), read inside P5's hub batch (`getTrainToday`, one
// parallel round trip) and only while `learn-v3` is on; off, both fields stay absent and the hub is P5's.
//
//   lessons       L1 "Legend lessons · Morphy 2 of 5 · Tal 0 of 4": ≤ 3 legends that have the member's progress or a
//                 path lesson, from `getLessonProgressSummary` (Q-L3, 1 statement, shared within the request).
//   openingLines  L5 "Opening lines · 3 due" (D8-10): Q-T1 over the member's OPENING cards (1 statement on P5's
//                 `training_cards_userId_deck_due_idx`), with "Next due Tomorrow 08:00" when nothing is due.
// No `import "server-only"` here and only lazy imports of the server-only resolvers (after the flag check): P5's
// plain-node unit tests load bank.server.ts / today.server.ts, which import this module; it is imported only by
// server modules.
import { Prisma } from "@repo/db";
import { TRAIN_TODAY_LESSON_ROWS, type TrainToday, type TrainTodayLessonRow, type TrainTodayOpeningLines } from "@repo/contracts/http/train";
import type { LessonProgressSummary } from "@repo/contracts/http/learn";
import { DEFAULT_DAY_START_HOUR } from "@repo/chess-training/constants";
import { openingDueLabel } from "@repo/chess-training/opening/due-label";
import type { Viewer } from "@/lib/auth/viewer";
import type { LessonIndexRow } from "@/lib/data/catalog/volumes";
import { timeZoneOf } from "@/lib/train/day.server";
import { asDate, at, num, trainDeps, type TrainDeps } from "@/lib/train/db.server";
import { learnSlotsOn, noteSlotShown } from "./slot-common.server";

type HubViewer = Pick<Viewer, "id" | "ref" | "user" | "entitlement" | "onboarding">;

export type HubLearnRows = Pick<TrainToday, "lessons" | "openingLines">;

// ── L1 ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The row's legends (pure): those with a started or completed lesson, or with a lesson on the five-game path, in the
 * summary's order (path order of their first lesson), at most three.
 */
export function lessonRowsOf(summary: LessonProgressSummary, lessons: readonly Pick<LessonIndexRow, "legendSlug" | "pathOrder">[]): TrainTodayLessonRow[] {
  const onPath = new Set(lessons.filter((l) => l.pathOrder !== null).map((l) => l.legendSlug));
  return summary.legends
    .filter((g) => g.total > 0 && (onPath.has(g.legendSlug) || g.lessons.some((l) => l.status !== "not_started")))
    .slice(0, TRAIN_TODAY_LESSON_ROWS)
    .map((g) => ({ legendSlug: g.legendSlug, legendShort: g.legendShort.slice(0, 40), done: g.done, total: g.total, nextSlug: g.nextSlug }));
}

// ── L5: Q-T1 ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** Q-T1: the member's OPENING cards due at `now`, all of them, the earliest due, and the profile's day start. */
export function openingLinesSql(userId: bigint, now: Date): Prisma.Sql {
  return Prisma.sql`SELECT count(*) FILTER (WHERE c.due <= ${at(now)} AND (c."suspendedUntil" IS NULL OR c."suspendedUntil" <= ${at(now)}))::int AS due,
      count(*)::int AS total,
      min(GREATEST(c.due, COALESCE(c."suspendedUntil", c.due))) AS "nextDue",
      (SELECT tp."dayStartHour" FROM training_profiles tp WHERE tp."userId" = ${userId}) AS "dayStartHour"
    FROM training_cards c WHERE c."userId" = ${userId} AND c.deck = 'OPENING'`;
}

export type OpeningLinesRow = { due: number; total: number; nextDue: Date | string | null; dayStartHour: number | null };

/** The row's counts and, when nothing is due, the next due's label in the member's zone and training day. */
export function openingLinesOf(row: OpeningLinesRow | undefined, now: Date, timeZone: string): TrainTodayOpeningLines {
  const due = num(row?.due ?? 0);
  const total = num(row?.total ?? 0);
  const next = asDate(row?.nextDue ?? null);
  const dayStartHour = row?.dayStartHour === null || row?.dayStartHour === undefined ? DEFAULT_DAY_START_HOUR : num(row.dayStartHour);
  return { due, total, nextDueLabel: due === 0 && next ? openingDueLabel(next, now, timeZone, { dayStartHour }).slice(0, 40) : null };
}

// ── The provider ─────────────────────────────────────────────────────────────────────────────────────────────────
/** L1 + L5 for the hub (absent with `learn-v3` off). Two statements in parallel, none with the flag off. */
export async function hubLearnRows(viewer: HubViewer, now: Date, deps: TrainDeps = trainDeps()): Promise<HubLearnRows> {
  if (!(await learnSlotsOn(viewer))) return {};
  const [{ getLessonProgressSummary }, { lessonsIndex }] = await Promise.all([import("@/lib/learn/slots.server"), import("@/lib/data/catalog/volumes")]);
  const [summary, index, lines] = await Promise.all([
    getLessonProgressSummary(viewer),
    lessonsIndex(),
    deps.db.$queryRaw<OpeningLinesRow[]>(openingLinesSql(viewer.id, now)),
  ]);
  const lessons = lessonRowsOf(summary, [...index.values()]);
  const next = lessons.find((l) => l.nextSlug !== null)?.nextSlug;
  if (next) noteSlotShown(viewer, { slot: "hub_row", slug: next, themeMatched: false }, now);
  return { lessons, openingLines: openingLinesOf(lines[0], now, timeZoneOf(viewer)) };
}
