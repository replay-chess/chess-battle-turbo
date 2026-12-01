// `/play/friend/[code]`: the creator's share page (phase-09 plan §4.4, §5.3 share row). Member only (layout), dynamic
// RSC: the creator's own uncached read (`getChallengeForCreator`), then — not the creator → `/join/<code>`, accepted →
// `/game/<ref>` — the client screen with the projection as its initial query data (no client fetch on load). `?to=`
// is the hub's opponent hint, pattern-checked and never sent to the server.
import { notFound, redirect } from "next/navigation";
import { ChallengeShareScreen } from "@/features/play/challenge/ChallengeShareScreen";
import { opponentHint } from "@/features/play/challenge/challenge-copy";
import { requireMemberPage } from "@/lib/auth/require-member-page";
import { challengeCodeOf, challengeOptionsOf, getChallengeForCreator } from "@/lib/data/challenges";
import { appUrl } from "@/lib/site-url";
import { challengeJoinPath } from "@repo/contracts/http/play-paths";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ code: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function FriendSharePage({ params, searchParams }: Props) {
  const [{ code: segment }, sp] = await Promise.all([params, searchParams]);
  const code = challengeCodeOf(segment);
  if (!code) notFound();
  const toRaw = Array.isArray(sp.to) ? sp.to[0] : sp.to;
  const to = opponentHint(toRaw);
  if (code !== segment) redirect(`/play/friend/${code}${to ? `?to=${encodeURIComponent(to)}` : ""}`);

  const viewer = await requireMemberPage({ returnTo: `/play/friend/${code}` });
  const record = await getChallengeForCreator(viewer.id, code);
  if (!record) notFound();
  // (the layout already sent anyone but the creator to /join/<code>, and an accepted link to its game)
  if (record === "not_creator") redirect(challengeJoinPath(code));

  return (
    <ChallengeShareScreen
      initial={record.dto}
      url={appUrl(challengeJoinPath(code))}
      options={await challengeOptionsOf(record)}
      to={to}
      nowMs={Date.now()}
    />
  );
}
