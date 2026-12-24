// getPositionExplanation (phase-08 plan D8-7, §5.3 S10, IC §0.23): the one reader of a position's authored explanation.
// Server only. No `server-only` import on purpose: P3's legend comparison (lib/services/analysis/legend.ts) reads
// through it and is imported by plain Node tests; positions-play.ts re-exports it behind the guard.
//
// Once B4 has moved an explanation to the media bucket (`explanationUrl`, immutable keys) it is fetched from there,
// cached by Next's fetch cache (tag `positions`; no time-based revalidation, D8-17); until then the inline
// column (`chess_positions.explanation`) is used. The caller zod-parses the JSON (P3's `StaticExplanation`). An
// object's URL changes whenever B4 rewrites it (versioned keys), so the fetch cache needs no per-position tag.
import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { Prisma } from "@repo/db";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export type ExplanationSource = { explanationUrl: string | null; explanation?: unknown };

export type ExplanationDeps = {
  fetchJson: (url: string, tags: string[]) => Promise<unknown>;
  mediaUrl: string | undefined;
};

const defaultDeps = (): ExplanationDeps => ({
  fetchJson: async (url, tags) => {
    const res = await fetch(url, { cache: "force-cache", next: { tags } });
    if (!res.ok) throw new Error(`explanation fetch ${res.status}`);
    return (await res.json()) as unknown;
  },
  mediaUrl: process.env.NEXT_PUBLIC_MEDIA_URL,
});

/** True when `url` is an https URL on the media host (nothing else is ever fetched). */
export function isMediaUrl(url: string, mediaUrl: string | undefined): boolean {
  if (!mediaUrl) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.host === new URL(mediaUrl).host;
  } catch {
    return false;
  }
}

/** The authored explanation of an opening (R2, B4); parsed before use (plan §11 "Content integrity"). */
const OpeningExplanation = z.object({ segments: z.array(z.object({ narration: z.string().max(4000).optional() }).loose()).max(400) }).loose();

/** An opening's explanation as plain paragraphs (S10, CAT-2); empty without one, or when it cannot be read. */
export async function openingProse(url: string | null, slug: string, deps: ExplanationDeps = defaultDeps()): Promise<string[]> {
  if (!url || !isMediaUrl(url, deps.mediaUrl)) return [];
  try {
    const parsed = OpeningExplanation.safeParse(await deps.fetchJson(url, ["openings", `opening:${slug}`]));
    if (!parsed.success) return [];
    return parsed.data.segments.map((s) => (s.narration ?? "").trim()).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * The explanation JSON of position `ref`, or null. With `known` (the caller's own row already holds `explanationUrl`
 * and, when that is null, the inline column) it runs no statement; without it, one PK-indexed read.
 */
export async function getPositionExplanation(
  ref: string,
  known?: ExplanationSource,
  deps: ExplanationDeps = defaultDeps(),
): Promise<unknown | null> {
  let source = known;
  if (!source) {
    const rows = await rawDb(prisma).$queryRaw<{ explanationUrl: string | null; explanation: unknown }[]>(Prisma.sql`
      SELECT "explanationUrl", CASE WHEN "explanationUrl" IS NULL THEN explanation END AS explanation
        FROM chess_positions WHERE "referenceId" = ${ref}`);
    source = rows[0];
    if (!source) return null;
  }
  if (source.explanationUrl) {
    if (!isMediaUrl(source.explanationUrl, deps.mediaUrl)) return null;
    try {
      return await deps.fetchJson(source.explanationUrl, ["positions"]);
    } catch (err) {
      Sentry.captureMessage("catalog.explanation_fetch_failed", { level: "warning", extra: { ref, error: String(err) } });
      return null;
    }
  }
  return source.explanation ?? null;
}
