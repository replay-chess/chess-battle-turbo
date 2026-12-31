// Lesson payloads (phase-08 plan §8.6, D8-3, D8-14): `getLessonPayload(slug)` assembles the whole lesson (about 6 KB
// for the Opera Game) for the member's player, from one cached statement per lesson version (Q-L1: the lesson row,
// its steps, its legend and the "lesson n of N" counts). Published lessons only. Server only.
//
// Lesson content ships whole to the client, the legend's moves included: a lesson teaches its game's moves, so that
// is content, not a spoiler (D8-14); the practice spoiler rule does not apply here.
import "server-only";
import { cache } from "react";
import { Prisma } from "@repo/db";
import { pgnSans, replaySans, STANDARD_START_FEN } from "@repo/chess-training/opening/line";
import type { LessonPayload } from "@repo/contracts/http/learn";
import { cachedData } from "@/lib/api/context";
import { CATALOG_VERSION_TAG } from "@/lib/catalog/tags";
import { rawDb, type GamesDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { lessonsIndex, type LessonIndexRow } from "./volumes";

export { lessonsIndex, type LessonIndexRow };

type StepJson = {
  ply: number;
  san: string;
  uci: string;
  fenAfter: string;
  narration: string | null;
  checkpoint: boolean;
  prompt: string | null;
  hint: string | null;
  correctText: string | null;
  badge: string | null;
  alsoAccept: string | null;
};

type Row = {
  slug: string;
  title: string;
  idea: string;
  event: string;
  year: number;
  whiteName: string;
  blackName: string;
  legendColor: string;
  pgn: string;
  startPly: number;
  endPly: number;
  intro: string;
  story: string;
  outro: string;
  durationSec: number;
  contentVersion: number;
  playItOutPly: number | null;
  legendSlug: string;
  legendName: string;
  positionSlug: string | null;
  legendTotal: number;
  legendPos: number;
  steps: StepJson[] | null;
};

/** The position after `plies` plies of the lesson's score (the player's start board). */
export function startFenOf(pgn: string, plies: number): string {
  if (plies <= 0) return STANDARD_START_FEN;
  const replayed = replaySans(pgnSans(pgn).slice(0, plies));
  return replayed[replayed.length - 1]?.fen ?? STANDARD_START_FEN;
}

/** The payload of one row (pure; exported for the unit test). */
export function toLessonPayload(r: Row): LessonPayload {
  const color: "w" | "b" = r.legendColor === "b" ? "b" : "w";
  const tokens = r.legendName.trim().split(/\s+/);
  return {
    slug: r.slug,
    title: r.title,
    idea: r.idea,
    legend: { slug: r.legendSlug, short: (tokens[tokens.length - 1] ?? r.legendName).slice(0, 20), name: r.legendName },
    event: r.event,
    year: r.year,
    whiteName: r.whiteName,
    blackName: r.blackName,
    legendColor: color,
    orient: color,
    startPly: r.startPly,
    endPly: r.endPly,
    startFen: startFenOf(r.pgn, r.startPly),
    steps: (r.steps ?? []).map((s) => ({
      ply: s.ply,
      san: s.san,
      uci: s.uci,
      fen: s.fenAfter,
      narration: s.narration,
      checkpoint: s.checkpoint
        ? {
            prompt: s.prompt ?? "",
            hint: s.hint ?? "",
            correctText: s.correctText ?? "",
            badge: s.badge ?? "best",
            alsoAccept: s.alsoAccept ? s.alsoAccept.trim().split(/\s+/) : [],
          }
        : null,
    })),
    intro: r.intro,
    story: r.story,
    outro: r.outro,
    durationSec: r.durationSec,
    contentVersion: r.contentVersion,
    legendIndex: { order: r.legendPos, total: r.legendTotal },
    playItOut:
      r.positionSlug && r.playItOutPly !== null ? { positionSlug: r.positionSlug, fromMove: Math.floor(r.playItOutPly / 2) + 1 } : null,
  };
}

/** Q-L1 (one statement): a published lesson with its steps, or null. */
export async function loadLessonPayload(slug: string, db: Pick<GamesDb, "$queryRaw"> = rawDb(prisma)): Promise<LessonPayload | null> {
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`
    SELECT s.slug, s.title, s.idea, s.event, s.year, s."whiteName", s."blackName", s."legendColor", s.pgn,
           s."startPly", s."endPly", s.intro, s.story, s.outro, s."durationSec", s."contentVersion", s."playItOutPly",
           l.slug AS "legendSlug", l.name AS "legendName", cp.slug AS "positionSlug",
           (SELECT count(*) FROM lessons x WHERE x."legendId" = s."legendId" AND x."isPublished")::int AS "legendTotal",
           (SELECT count(*) FROM lessons x
             WHERE x."legendId" = s."legendId" AND x."isPublished" AND x."legendOrder" <= s."legendOrder")::int AS "legendPos",
           (SELECT json_agg(json_build_object(
                     'ply', st.ply, 'san', st.san, 'uci', st.uci, 'fenAfter', st."fenAfter", 'narration', st.narration,
                     'checkpoint', st.checkpoint, 'prompt', st.prompt, 'hint', st.hint, 'correctText', st."correctText",
                     'badge', st.badge, 'alsoAccept', st."alsoAccept") ORDER BY st.ply)
              FROM lesson_steps st WHERE st."lessonId" = s.id) AS steps
      FROM lessons s
      JOIN legends l ON l.id = s."legendId"
      LEFT JOIN chess_positions cp ON cp.id = s."chessPositionId" AND cp."isActive" AND cp.slug IS NOT NULL
     WHERE s.slug = ${slug} AND s."isPublished" AND l.slug IS NOT NULL`);
  const row = rows[0];
  return row ? toLessonPayload(row) : null;
}

/**
 * The lesson payload of `slug` (published only), or null. A per-slug Data Cache entry (tags `lesson:<slug>`,
 * `lessons`, `catalog-version`), read only by member pages.
 */
export const getLessonPayload = cache(async (slug: string): Promise<LessonPayload | null> =>
  cachedData(() => loadLessonPayload(slug), ["catalog-lesson", "v1", slug], {
    tags: [`lesson:${slug}`, "lessons", CATALOG_VERSION_TAG],
    revalidate: false,
  })(),
);
