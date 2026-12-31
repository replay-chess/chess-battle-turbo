// The member Learn DAL (phase-08 plan §5.3 S7/S8, §7.3 LRN-1, §8.7 "Next lesson"): the viewer's lesson progress, read
// with one statement each and joined in memory with the cached `lessonsIndex()` (published lessons, meta only). Server
// only; React `cache()` per request. Nothing here writes (LRN-2 writes in lib/learn/progress.server.ts).
//
//   getLessonProgress(viewer, lessonId)     PK read of one row (S7 resume point, S8 stars and answers)
//   getLessonProgressSummary(viewer)        Q-L3: every row of the viewer → per-legend done/total/next (LRN-1, S13 L1)
//   nextLesson(viewer, lesson, from)        D8-11: legend order from a legend page, else the five-game path
import "server-only";
import { cache } from "react";
import { Prisma } from "@repo/db";
import type { LessonProgressSummary, LessonStatusWire } from "@repo/contracts/http/learn";
import type { Viewer } from "@/lib/auth/viewer";
import { shortNameOf } from "@/lib/catalog/legends";
import { lessonsIndex, type LessonIndexRow } from "@/lib/data/catalog/volumes";
import { rawDb, type GamesDb } from "@/lib/games/snapshot.server";
import { progressOfRow, statusWire, type LessonFrom, type ProgressState } from "@/lib/learn/progress.server";
import { prisma } from "@/lib/prisma";

type Db = Pick<GamesDb, "$queryRaw">;
const db0 = (): Db => rawDb(prisma);

export type { ProgressState };

/** One row of the viewer's progress, as the summary needs it. */
export type ProgressBrief = { lessonId: string; status: LessonStatusWire; bestStars: number };

// ── Reads ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The viewer's row for one lesson, or null (never started). One PK read. */
export async function readLessonProgress(userId: bigint, lessonId: string, db: Db = db0()): Promise<ProgressState | null> {
  const rows = await db.$queryRaw<Parameters<typeof progressOfRow>[0][]>(Prisma.sql`
    SELECT status::text AS status, "lastPly", "contentVersion", "bestStars", "lastStars", attempts, checkpoints,
           "runId"::text AS "runId", "lastSeq", "runCompletedAt", "completedAt"
      FROM lesson_progress WHERE "userId" = ${userId} AND "lessonId" = ${BigInt(lessonId)}`);
  return rows[0] ? progressOfRow(rows[0]) : null;
}

/** Q-L3 (one statement): every progress row of the viewer (the PK prefix). */
export async function readProgressBriefs(userId: bigint, db: Db = db0()): Promise<ProgressBrief[]> {
  const rows = await db.$queryRaw<{ lessonId: string; status: string; bestStars: number }[]>(Prisma.sql`
    SELECT "lessonId"::text AS "lessonId", status::text AS status, "bestStars" FROM lesson_progress WHERE "userId" = ${userId}`);
  return rows.map((r) => ({
    lessonId: r.lessonId,
    status: statusWire(r.status === "COMPLETED" || r.status === "IN_PROGRESS" ? r.status : "NOT_STARTED"),
    bestStars: Number(r.bestStars),
  }));
}

/** S7/S8: the viewer's row for one lesson (null = never started). */
export const getLessonProgress = cache(
  async (viewer: Pick<Viewer, "id">, lessonId: string): Promise<ProgressState | null> => readLessonProgress(viewer.id, lessonId),
);

const briefsOf = cache(async (viewer: Pick<Viewer, "id">): Promise<ProgressBrief[]> => readProgressBriefs(viewer.id));

/** LRN-1 `scope=all`, S13 L1: every legend with a published lesson. One statement. */
export const getLessonProgressSummary = cache(async (viewer: Pick<Viewer, "id">): Promise<LessonProgressSummary> => {
  const [index, briefs] = await Promise.all([lessonsIndex(), briefsOf(viewer)]);
  return summaryOf([...index.values()], briefs);
});

/** The ids of the lessons the viewer completed (Q-L4; next-lesson fallbacks and the slot resolvers). */
export const getCompletedLessonIds = cache(async (viewer: Pick<Viewer, "id">): Promise<ReadonlySet<string>> => {
  const briefs = await briefsOf(viewer);
  return new Set(briefs.filter((b) => b.status === "completed").map((b) => b.lessonId));
});

// ── Pure joins (exported for the unit tests) ─────────────────────────────────────────────────────────────────────

const byLegendOrder = (a: LessonIndexRow, b: LessonIndexRow) => a.legendOrder - b.legendOrder;

/**
 * The summary of `lessons` (published, any order) against the viewer's rows: per legend (in the index's path order of
 * their first lesson), the lessons in legend order with their status and best stars, `done` = completed, `nextSlug` =
 * the first lesson in legend order that is not completed (null when every one is).
 */
export function summaryOf(lessons: readonly LessonIndexRow[], briefs: readonly ProgressBrief[]): LessonProgressSummary {
  const byId = new Map(briefs.map((b) => [b.lessonId, b]));
  const groups = new Map<string, LessonIndexRow[]>();
  for (const l of lessons) groups.set(l.legendSlug, [...(groups.get(l.legendSlug) ?? []), l]);
  return {
    legends: [...groups.entries()].map(([legendSlug, rows]) => {
      const ordered = [...rows].sort(byLegendOrder);
      const items = ordered.map((l) => {
        const b = byId.get(l.id);
        return { slug: l.slug, status: b?.status ?? ("not_started" as const), bestStars: b?.bestStars ?? 0 };
      });
      const next = items.find((i) => i.status !== "completed");
      return {
        legendSlug,
        legendShort: ordered[0]!.legendShort,
        done: items.filter((i) => i.status === "completed").length,
        total: items.length,
        nextSlug: next?.slug ?? null,
        lessons: items,
      };
    }),
  };
}

/** One legend's entry (LRN-1 `?legend=`): its lessons, or an empty entry for a legend with none published. */
export function legendSummaryOf(summary: LessonProgressSummary, legend: { slug: string; name: string }): LessonProgressSummary {
  const hit = summary.legends.find((l) => l.legendSlug === legend.slug);
  return {
    legends: [hit ?? { legendSlug: legend.slug, legendShort: shortNameOf(legend.name), done: 0, total: 0, nextSlug: null, lessons: [] }],
  };
}

export type NextLesson = { slug: string; title: string; legendShort: string };

const toNext = (l: LessonIndexRow): NextLesson => ({ slug: l.slug, title: l.title.slice(0, 80), legendShort: l.legendShort });

/**
 * D8-11 (pure): `from = legend` → the lowest `legendOrder` above this lesson's, within its legend (null after the
 * legend's last lesson). Any other entry → the lowest `pathOrder` above this one; a lesson outside the path → the
 * first path lesson the viewer has not completed (Q-L4). Never the lesson itself.
 */
export function nextLessonOf(
  lessons: readonly LessonIndexRow[],
  lesson: Pick<LessonIndexRow, "slug" | "legendSlug" | "legendOrder" | "pathOrder">,
  from: LessonFrom | null,
  completedIds: ReadonlySet<string>,
): NextLesson | null {
  const others = lessons.filter((l) => l.slug !== lesson.slug);
  if (from === "legend") {
    const next = others.filter((l) => l.legendSlug === lesson.legendSlug && l.legendOrder > lesson.legendOrder).sort(byLegendOrder)[0];
    return next ? toNext(next) : null;
  }
  const path = others.filter((l) => l.pathOrder !== null).sort((a, b) => a.pathOrder! - b.pathOrder!);
  if (lesson.pathOrder !== null) {
    const next = path.find((l) => l.pathOrder! > lesson.pathOrder!);
    return next ? toNext(next) : null;
  }
  const open = path.find((l) => !completedIds.has(l.id));
  return open ? toNext(open) : null;
}

/** The viewer's next lesson after `lesson` (≤ 1 statement: only the path fallback reads the viewer's rows). */
export async function nextLesson(
  viewer: Pick<Viewer, "id">,
  lesson: Pick<LessonIndexRow, "slug" | "legendSlug" | "legendOrder" | "pathOrder">,
  from: LessonFrom | null,
): Promise<NextLesson | null> {
  const lessons = [...(await lessonsIndex()).values()];
  const needsRows = from !== "legend" && lesson.pathOrder === null;
  const done = needsRows ? await getCompletedLessonIds(viewer) : new Set<string>();
  return nextLessonOf(lessons, lesson, from, done);
}

/** "The first legend lesson finished" (S8, derived; persisted milestones are P10's): the viewer completed exactly one. */
export function isFirstLessonMilestone(briefs: readonly ProgressBrief[]): boolean {
  return briefs.filter((b) => b.status === "completed").length === 1;
}

/** S8's milestone check for the viewer (shares the summary's statement within a request). */
export async function completedLessonsCount(viewer: Pick<Viewer, "id">): Promise<number> {
  return (await briefsOf(viewer)).filter((b) => b.status === "completed").length;
}
