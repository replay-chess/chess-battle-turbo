// /learn/lessons/[slug]/complete?run=<runId> (phase-08 plan S8, §5.3 S8): the lesson-complete card. Members only,
// `noindex`, 404 while `learn-v3` is off. Rendered from the member's row (stars, best, that run's answers for the
// sentence) + the next lesson (D8-11) + the derived first-lesson milestone; no client fetch. A visit without a
// completed run (no row, never completed, or this run still in progress) goes back to the player.
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { LESSON_FROM } from "@repo/analytics";
import { buildCompleteSentence, moveLabel } from "@repo/chess-training/lesson/sentence";
import { StaticBoard } from "@/components/board/StaticBoard";
import type { Sq } from "@/components/board/types";
import { LessonCompleteCard } from "@/features/learn/lesson/LessonCompleteCard";
import type { LessonFrom } from "@/features/learn/lesson/LessonPlayer";
import { requireMemberPage } from "@/lib/auth/require-member-page";
import { getLessonPayload } from "@/lib/data/catalog/lessons";
import { lessonsIndex } from "@/lib/data/catalog/volumes";
import { completedLessonsCount, getLessonProgress, nextLesson } from "@/lib/data/learn";
import { getFlags } from "@/lib/flags";
import { createMetadata } from "@/lib/seo";

export const dynamic = "force-dynamic";

export const metadata: Metadata = createMetadata({
  title: "Lesson Complete",
  description: "How you did in a legend lesson.",
  path: "/learn/lessons",
  noIndex: true,
});

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function LessonCompletePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Search> }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const run = one(sp.run) ?? "";
  const rawFrom = one(sp.from);
  const from: LessonFrom | null = (LESSON_FROM as readonly string[]).includes(rawFrom ?? "") ? (rawFrom as LessonFrom) : null;
  const playerHref = `/learn/lessons/${encodeURIComponent(slug)}${from ? `?from=${from}` : ""}`;
  const viewer = await requireMemberPage({ returnTo: playerHref });
  if (!(await getFlags(viewer))["learn-v3"]) notFound();
  const [payload, index] = await Promise.all([getLessonPayload(slug), lessonsIndex()]);
  const lesson = index.get(slug);
  if (!payload || !lesson) notFound();
  const row = await getLessonProgress(viewer, lesson.id);
  if (!row || row.status !== "COMPLETED" || !row.completedAt || (row.runId === run && !row.runCompletedAt)) redirect(playerHref);

  const [next, completed] = await Promise.all([nextLesson(viewer, lesson, from), completedLessonsCount(viewer)]);
  const thisRun = row.runId === run && row.runCompletedAt !== null;
  const stars = thisRun ? row.lastStars : row.bestStars;
  const results = Object.fromEntries(Object.entries(row.checkpoints).map(([ply, r]) => [Number(ply), r]));
  const allAnswered = payload.steps.filter((s) => s.checkpoint).every((s) => results[s.ply] !== undefined);
  const sentence = thisRun && allAnswered ? buildCompleteSentence(results, payload.steps, payload.legend) : `You finished the lesson with ${stars} of 3 stars.`;
  const milestone = thisRun && completed === 1 && row.completedAt.getTime() === row.runCompletedAt!.getTime();

  const last = payload.steps[payload.steps.length - 1];
  const finalFen = last?.fen ?? payload.startFen;
  const mate = !!last && last.san.endsWith("#");
  const result = mate ? (last.ply % 2 === 1 ? "1–0" : "0–1") : null;
  const label = last ? (mate ? `Final position: ${last.san.replace(/#$/, "")} is checkmate.` : `Final position after ${moveLabel(last.ply, last.san)}.`) : "Final position.";
  const nextFrom = from ?? "legend";

  return (
    <LessonCompleteCard
      slug={slug}
      legendShort={payload.legend.short}
      indexLabel={`${payload.legendIndex.order} of ${payload.legendIndex.total}`}
      stars={stars}
      bestStars={row.bestStars}
      sentence={sentence}
      milestone={milestone}
      next={next ? { title: next.title, href: `/learn/lessons/${next.slug}?from=${nextFrom}`, order: from === "legend" ? "legend" : "path" } : null}
      replayHref={playerHref}
      playItOut={payload.playItOut ? { href: `/play/legend/${payload.playItOut.positionSlug}?entry=lesson`, fromMove: payload.playItOut.fromMove } : null}
      backHref={`/legends/${payload.legend.slug}`}
      board={
        <>
          <div>
            <StaticBoard fen={finalFen} label={label} orientation={payload.orient} lastMove={last ? [last.uci.slice(0, 2) as Sq, last.uci.slice(2, 4) as Sq] : undefined} data-testid="lesson-complete-board" />
          </div>
          <span className="ls-mono" style={{ fontSize: "0.8125rem", color: "var(--cb-text-soft)" }}>
            {last ? `${moveLabel(last.ply, last.san)}${result ? ` · ${result}` : ""}` : null}
          </span>
        </>
      }
    />
  );
}
