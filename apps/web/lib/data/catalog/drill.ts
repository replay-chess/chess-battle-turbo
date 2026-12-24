// Opening lines (phase-08 plan §5.3 S10/S11, §8.8): `getOpeningDetail(slug)` (CAT-2, the stepper page) and
// `getDrill(slug)` (the line drill, LRN-3, the runner's opening item). Both are derived in memory from the cached
// opening volumes (no statement once they are warm) with TRN's line module (chess.js, server side here, so the pages
// ship precomputed FENs and only the drill loads chess.js), memoised per volume version. Server only.
import "server-only";
import * as Sentry from "@sentry/nextjs";
import { buildDrill, type OpeningDrill as TrnDrill } from "@repo/chess-training/opening/line";
import type { Letter, OpeningDetail, OpeningLegend } from "@repo/contracts/http/catalog";
import type { OpeningDrill } from "@repo/contracts/http/learn";
import { ecoCategory } from "@/lib/catalog/eco";
import { initialsOf } from "@/lib/catalog/legends";
import type { OpeningVolumeRow } from "@/lib/catalog/openings";
import { heroLegendOf, isPublicPosition, type PositionVolumeRow } from "@/lib/catalog/positions";
import { shortName } from "@/lib/catalog/titles";
import { isMediaUrl, openingProse } from "./explanation";
import { memoByVersion, openingSlugIndex, openingsVolume, positionsVolume } from "./volumes";

function lineOf(row: OpeningVolumeRow): TrnDrill | null {
  try {
    return buildDrill({ pgn: row.pgn, drillLine: row.drillLine, moveNotes: row.moveNotes });
  } catch (err) {
    Sentry.captureMessage("catalog.opening_line_invalid", { level: "warning", extra: { slug: row.slug, error: String(err) } });
    return null;
  }
}

async function rowAndLine(slug: string): Promise<{ row: OpeningVolumeRow; line: TrnDrill; letter: Letter } | null> {
  const letter = (await openingSlugIndex()).get(slug);
  if (!letter) return null;
  const entry = await openingsVolume(letter);
  const bySlug = memoByVersion(`openingsBySlug:${letter}`, entry.v, () => new Map(entry.data.map((o) => [o.slug, o])));
  const row = bySlug.get(slug);
  if (!row) return null;
  const line = memoByVersion(`openingLine:${slug}`, entry.v, () => lineOf(row));
  return line ? { row, line, letter } : null;
}

const plies = (line: TrnDrill) => ({
  san: line.plies.map((p) => p.san),
  uci: line.plies.map((p) => p.uci),
  fens: line.plies.map((p) => p.fen),
});

/** S10 "Legends who played it": the first three public legend positions with this ECO code. */
export function openingLegends(positions: readonly PositionVolumeRow[], eco: string): OpeningLegend[] {
  const out: OpeningLegend[] = [];
  for (const p of positions) {
    if (out.length === 3) break;
    const hero = heroLegendOf(p);
    if (p.ecoCode !== eco || !hero || !isPublicPosition(p)) continue;
    const players = `${shortName(p.white)} vs ${shortName(p.black)}`;
    out.push({ slug: hero.slug, label: p.year ? `${players}, ${p.year}` : players, initials: initialsOf(hero.name) });
  }
  return out;
}

/** CAT-2 / S10: one opening with its teaching line, its legends and its explanation, or null for an unknown slug. */
export async function getOpeningDetail(slug: string): Promise<OpeningDetail | null> {
  const [found, positions] = await Promise.all([rowAndLine(slug), positionsVolume()]);
  if (!found) return null;
  const { row, line, letter } = found;
  const explanationUrl = row.explanationUrl && isMediaUrl(row.explanationUrl, process.env.NEXT_PUBLIC_MEDIA_URL) ? row.explanationUrl : null;
  return {
    slug: row.slug,
    ref: row.ref,
    eco: row.eco,
    name: row.name.slice(0, 200),
    line: row.line,
    family: letter,
    fen: row.fen,
    plies: plies(line),
    ideas: line.ideas,
    userColor: line.userColor,
    explanationUrl,
    legends: openingLegends(positions.data, row.eco),
    prose: await openingProse(explanationUrl, row.slug),
  };
}

/**
 * S11 / LRN-3: the drill script of an opening, or null for an unknown slug. A line shorter than DRILL_MIN_PLIES is
 * returned too (`plies.uci.length` tells): the drill page hides the drill and LRN-3 answers 409 drill_not_available.
 */
export async function getDrill(slug: string): Promise<OpeningDrill | null> {
  const found = await rowAndLine(slug);
  if (!found) return null;
  const { row, line } = found;
  const family = ecoCategory(row.eco);
  return {
    slug: row.slug,
    eco: row.eco,
    name: row.name.slice(0, 200),
    startFen: line.startFen,
    userColor: line.userColor,
    plies: plies(line),
    ideas: line.ideas,
    intro: family ? `${family.name}: ${family.description}.`.slice(0, 400) : "",
  };
}
