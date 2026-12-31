// /learn/lessons/[slug]?from=legend|guide|train|plan|home|summary|bank|weakness (phase-08 plan S7, §5.3 S7): the legend
// lesson player. Members only (`requireMemberPage()`: signed out → sign-in, non-member → pricing, both with the way
// back), `noindex`, 404 while `learn-v3` is off (IC §0.7) and for a missing or unpublished lesson. Dynamic: the
// member's progress row is read uncached (PK); the lesson content comes from the cached `getLessonPayload` (tag
// `lesson:<slug>`, D8-14: content ships whole). Immersive chrome the way the review and game routes do it (IC §0.6):
// the app shell stays, the player's own CSS hides the phone tab bar (its transport replaces it).
import type { Metadata } from "next";
import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { LESSON_FROM } from "@repo/analytics";
import { LessonPlayer, type LessonFrom } from "@/features/learn/lesson/LessonPlayer";
import { requireMemberPage } from "@/lib/auth/require-member-page";
import { getLessonPayload } from "@/lib/data/catalog/lessons";
import { lessonsIndex } from "@/lib/data/catalog/volumes";
import { getLessonProgress } from "@/lib/data/learn";
import { getFlags } from "@/lib/flags";
import { createMetadata } from "@/lib/seo";

export const dynamic = "force-dynamic";

export const metadata: Metadata = createMetadata({
  title: "Legend Lesson",
  description: "Guess a legend's moves, one lesson at a time.",
  path: "/learn/lessons",
  noIndex: true,
});

type Params = { slug: string };
type Search = Record<string, string | string[] | undefined>;

/** `?from=` as a known entry (D8-11), else null (a direct visit). */
function lessonFrom(raw: string | string[] | undefined): LessonFrom | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return (LESSON_FROM as readonly string[]).includes(v ?? "") ? (v as LessonFrom) : null;
}

export default async function LessonPage({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<Search> }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const from = lessonFrom(sp.from);
  const viewer = await requireMemberPage({ returnTo: `/learn/lessons/${encodeURIComponent(slug)}${from ? `?from=${from}` : ""}` });
  if (!(await getFlags(viewer))["learn-v3"]) notFound();
  const [payload, index] = await Promise.all([getLessonPayload(slug), lessonsIndex()]);
  const lesson = index.get(slug);
  if (!payload || !lesson) notFound();
  const row = await getLessonProgress(viewer, lesson.id);
  return (
    <LessonPlayer
      key={payload.contentVersion}
      payload={payload}
      progress={row ? { status: row.status, lastPly: row.lastPly, contentVersion: row.contentVersion, checkpoints: row.checkpoints } : null}
      from={from}
      userRef={viewer.ref}
      runId={randomUUID()}
    />
  );
}
