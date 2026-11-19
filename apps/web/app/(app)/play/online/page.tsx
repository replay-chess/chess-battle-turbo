// `/play/online?tc=5%2B3&pos=legend|start&color=white|random|black` (phase-09 plan §4.2, §4.3, §5.3 queue row): the
// matchmaking queue and match found. The layout gated the flag, the membership and a live game; this server render
// paints the board and the bars before the socket connects: the position of the day (the same pure function and pool
// the matchmaker uses, so the preview never disagrees with the game) and the member's pool rating from the viewer
// read (0 extra statements). Everything after that is the socket (useQueue); no /api/matchmaking.
import { redirect } from "next/navigation";
import { queueInitialOf } from "@/features/play/queue/queue-initial.server";
import { parseQueueParams, queueHref } from "@/features/play/queue/queue-machine";
import { QueueScreen } from "@/features/play/queue/QueueScreen";
import { requireMemberPage } from "@/lib/auth/require-member-page";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function PlayOnlinePage({ searchParams }: Props) {
  const params = parseQueueParams(await searchParams);
  if (!params) redirect("/play?tab=online");
  const viewer = await requireMemberPage({ returnTo: queueHref(params) });
  return <QueueScreen key={queueHref(params)} initial={queueInitialOf(viewer, params, Date.now())} />;
}
