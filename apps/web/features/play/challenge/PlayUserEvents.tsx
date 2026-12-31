"use client";
// The Play hub's user-room effects outside their own screens (phase-09 plan §5.5; interface-check §0.13): mounted once
// by the (app) layout for signed-in viewers while `play-hub-v3` is on. It renders nothing.
//   challenge:accepted / declined for a link no share page is showing → a toast (Go to the Board for an accept)
//   queue:matched from another tab of this member → "Match found in another tab" with Open Game
//   challenge:invited (fix-r7) → "<name> challenges you to a new game (3+2)" with Accept (the join page)
import { usePathname, useRouter } from "next/navigation";
import { notify } from "@/components/ui/toast";
import { acceptedToast, declinedToast, invitedHref, invitedToast, isWatchedChallenge, useChallengeEvents, useChallengeInvites } from "@/lib/realtime/handlers/challenge";
import { MATCH_ELSEWHERE_TOAST, OPEN_GAME, useQueueElsewhere } from "@/lib/realtime/handlers/queue";
import { SHARE_COPY } from "./challenge-copy";

export function PlayUserEvents() {
  const router = useRouter();
  // A page may boot the socket after this mounted (RealtimeBoot in its layout): re-subscribe on every navigation.
  const epoch = usePathname() ?? "";
  useChallengeEvents({
    epoch,
    filter: (code) => !isWatchedChallenge(code),
    onAccepted: (ev) =>
      notify.success(acceptedToast(ev), {
        id: `chl:${ev.code}`,
        action: { label: SHARE_COPY.goToBoard, onClick: () => router.push(`/game/${ev.gameRef}`) },
      }),
    onDeclined: (ev) => notify.info(declinedToast(ev), { id: `chl:${ev.code}:declined` }),
  });
  useChallengeInvites(
    (ev) =>
      notify.info(invitedToast(ev), {
        id: `chl:${ev.code}:invited`,
        duration: 60_000,
        testId: "rechallenge-toast",
        action: { label: SHARE_COPY.accept, onClick: () => router.push(invitedHref(ev)) },
      }),
    epoch,
  );
  useQueueElsewhere(
    (gameRef) => notify.info(MATCH_ELSEWHERE_TOAST, { id: `match:${gameRef}`, action: { label: OPEN_GAME, onClick: () => router.push(`/game/${gameRef}`) } }),
    true,
    epoch,
  );
  return null;
}
