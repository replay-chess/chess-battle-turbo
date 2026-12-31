// `/t/[slug]/join?c=<code>&i=<tag>&autojoin=1` (phase-12 plan §4.2, §5.3; board V4TournamentJoin). Public (D12-9); joining
// needs membership. First paint on the server (§5.3 step 1): TOU-12 by the link's code (a public tournament's own code
// when the URL has none: "falls back to slug"), and, signed in, TOU-7. JoinScreen decides the state from them
// (`not_found`, `closed`, `full`, `joined`, `paywalled`, the trial variant, signed out, `starting_soon`, `default`) and
// runs `autojoin=1` once. A code that leads to another tournament, an invite-only tournament without its code, or a
// cancelled one is `not_found` (the designed state, not a 404). noindex (§11.2). An inviter the signed-in viewer blocked
// is never named (§11.4).
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { INVITER_TAG_MAX, isInviteCode, normalizeInviteCode } from "@repo/contracts/http/tournaments.plain";
import { requestNow } from "@/lib/api/now";
import { getViewer } from "@/lib/auth/viewer";
import { getInvite, getMyTournamentState, viewerBlocked } from "@/lib/data/tournaments";
import { createMetadata } from "@/lib/seo";
import { publicInviteCode, tournamentsV3For, tournamentViewerOf } from "@/features/tournaments/pages.server";
import { JoinScreen } from "@/features/tournaments/screens/JoinScreen";

export const dynamic = "force-dynamic";

type Params = Promise<{ slug: string }>;
type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export const metadata: Metadata = createMetadata({
  title: "Join the Tournament",
  description: "You're invited to an arena tournament on ReplayChess.",
  path: "/t",
  noIndex: true,
});

export default async function TournamentJoinPage({ params, searchParams }: { params: Params; searchParams: Promise<SearchParams> }) {
  const slug = decodeURIComponent((await params).slug);
  const viewer = await getViewer();
  if (!(await tournamentsV3For(viewer))) notFound();
  const q = await searchParams;
  const asked = one(q.c);
  const fromLink = asked ? normalizeInviteCode(asked) : null;
  const code = fromLink && isInviteCode(fromLink) ? fromLink : asked ? null : await publicInviteCode(slug);
  const rawTag = one(q.i);
  const tag = rawTag && rawTag.length <= INVITER_TAG_MAX ? rawTag : null;
  const now = await requestNow();

  const found = code ? await getInvite(code, tag, now) : null;
  const shown = found && found.tournament.slug === slug ? found : null;
  const inviterRef = shown?.inviter?.ref ?? null;
  const [me, tv, blocked] = await Promise.all([
    viewer && shown ? getMyTournamentState(viewer, slug) : Promise.resolve(null),
    tournamentViewerOf(viewer),
    viewer && inviterRef ? viewerBlocked(viewer.id, inviterRef) : Promise.resolve(false),
  ]);
  // A member the viewer blocked never appears as "invited by" (§4.2, §8.8, §11.4); the screen keeps it hidden when it
  // refetches TOU-12 (public, viewer-independent) on the client.
  const invite = shown && blocked ? { ...shown, inviter: null } : shown;

  return <JoinScreen slug={slug} code={code} tag={tag} invite={invite} me={me} viewer={tv} autojoin={one(q.autojoin) === "1"} hideInviter={blocked} />;
}
