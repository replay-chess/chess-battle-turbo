// `/t/[slug]` gate and frame (phase-12 plan §4.0; interface check D-A). It runs before the page's loading.tsx streams
// (P2 FIX-A rule, as P9's `/s/[code]` layout), so these answers are real HTTP statuses, not a client-side redirect after
// a skeleton:
//   - `tournaments-v3` off for the viewer → 404 (the group's not-found: the URL is today's 404, flag off = today's site);
//   - the status router of the room (`/t/[slug]`): finished → `/t/[slug]/results`, cancelled →
//     `/tournaments?cancelled=<slug>`; and the results page while not finished → `/t/[slug]` (307 on dev);
//   - an unknown slug on the room or results → 404 with the tournament's own not-found (`../not-found.tsx`; the join page
//     shows its designed `not_found` state instead).
// The pages repeat the same checks for client navigations inside the segment (a layout does not re-render there); every
// read is the request-cached loader (`getViewer`, `getFlags`, the cached snapshot), so a hard load makes no second
// statement. Then the frame: the app shell for members, the marketing header above a lock-mode stage for everyone else.
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { requestNow } from "@/lib/api/now";
import { PATHNAME_HEADER } from "@/lib/auth/require-member-page";
import { getViewer } from "@/lib/auth/viewer";
import { getTournamentSnapshot } from "@/lib/data/tournaments";
import { resultsRedirect, roomRedirect, TournamentFrame, tournamentsV3For } from "@/features/tournaments/pages.server";

/** Which page of the segment this request renders, from middleware's `x-rc-pathname` (path + query). */
function subOf(requested: string | null, slug: string): "room" | "results" | "other" {
  const path = (requested ?? "").split(/[?#]/)[0]!.replace(/\/+$/, "");
  const base = `/t/${slug}`;
  if (path === base) return "room";
  if (path === `${base}/results`) return "results";
  return "other";
}

export default async function TournamentSlugLayout({ params, children }: { params: Promise<{ slug: string }>; children: React.ReactNode }) {
  const { slug: raw } = await params;
  const slug = decodeURIComponent(raw);
  if (!(await tournamentsV3For(await getViewer()))) notFound();
  const sub = subOf((await headers()).get(PATHNAME_HEADER), raw);
  if (sub !== "other") {
    const snapshot = await getTournamentSnapshot(slug, await requestNow());
    if (!snapshot) notFound();
    const target = sub === "room" ? roomRedirect(slug, snapshot.tournament.phase) : resultsRedirect(slug, snapshot.tournament.phase);
    if (target) redirect(target);
  }
  return <TournamentFrame>{children}</TournamentFrame>;
}
