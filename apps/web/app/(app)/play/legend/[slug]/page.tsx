// /play/legend/[slug] (phase-08 plan S14): the entry of a legend practice game. Members only, the player only,
// `noindex` (metadata; no headers() call). With `learn-v3` off it does not exist (404, IC §0.7).
//   - an unfinished legend game of this member on this position → `redirect('/game/<ref>')` (Q-G1, resume);
//   - otherwise <StartingGame>: the position's board (public positions volume, no spoiler), "Starting the game…", the
//     engine prefetch, and PLAY-1 once from the client (an Idempotency-Key in sessionStorage), then /game/<ref>.
// `?entry=catalogue|detail|legend|next|home|onboarding|lesson|playhub` (default catalogue) and `?color=w|b`.
// Links here use `prefetch={false}`: a prefetch would compute the resume redirect for nothing.
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { LEGEND_ENTRIES, type LegendEntry } from "@repo/contracts/http/games";
import { requireMemberPage } from "@/lib/auth/require-member-page";
import { getFlags } from "@/lib/flags";
import { getPositionForPlay } from "@/lib/data/catalog/positions-play";
import { positionsBySlug } from "@/lib/data/catalog/volumes";
import { findResumableLegendGame, legendTitle } from "@/lib/games/legend.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { StartingGame } from "@/features/legend-practice/StartingGame";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Legend practice", robots: { index: false, follow: false } };

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SIDE = { w: "White", b: "Black" } as const;

function entryOf(raw: string | string[] | undefined): LegendEntry {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v && (LEGEND_ENTRIES as readonly string[]).includes(v) ? (v as LegendEntry) : "catalogue";
}

export default async function LegendPlayPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const entry = entryOf(sp.entry);
  const colorRaw = Array.isArray(sp.color) ? sp.color[0] : sp.color;
  const color = colorRaw === "w" || colorRaw === "b" ? colorRaw : undefined;
  const viewer = await requireMemberPage({ returnTo: `/play/legend/${encodeURIComponent(slug)}${entry !== "catalogue" ? `?entry=${entry}` : ""}` });
  if (!(await getFlags(viewer))["learn-v3"]) notFound();
  if (!SLUG.test(slug)) notFound();

  const position = await getPositionForPlay(slug, { now: new Date() });
  if (!position) notFound();
  const open = await findResumableLegendGame(rawDb(prisma), viewer.id, BigInt(position.id));
  if (open) redirect(`/game/${open.ref}`);

  const row = (await positionsBySlug()).get(slug);
  const title = row?.title ?? (row ? legendTitle(row) : `${position.white} vs ${position.black}`);
  const event = position.event?.trim() ?? "";
  const when = position.year && !event.includes(String(position.year)) ? [event, String(position.year)].filter(Boolean).join(" · ") : event;
  const subtitle = [when, `${SIDE[position.sideToMove]} to move`].filter(Boolean).join(" · ");
  const heroLegend = position.heroSide === "w" ? position.whiteLegend : position.blackLegend;
  const back =
    entry === "legend" && heroLegend?.slug
      ? { href: `/legends/${heroLegend.slug}`, label: heroLegend.name.split(/\s+/).pop() ?? heroLegend.name }
      : { href: `/legends/positions/${slug}`, label: "Position" };
  return (
    <StartingGame
      slug={slug}
      entry={entry}
      {...(color ? { color } : {})}
      fen={position.fen}
      orientation={color ?? position.heroSide}
      title={title}
      subtitle={subtitle}
      back={back}
    />
  );
}
