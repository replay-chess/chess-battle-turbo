// The `/join` page's chrome and the viewer's bar, shared by the page and the segment's 404 card (not-found.tsx): members
// get the app shell; everyone else gets the one-viewport stage under the guest top bar (phase-09 plan §4.5, §4.6).
import { initialsOf } from "@repo/domain/play/getChallengePublic";
import { ViewportStage } from "@/components/layout/ViewportStage";
import type { AcceptViewerCard } from "@/features/play/challenge/ChallengeAcceptScreen";
import { ratingText } from "@/features/play/challenge/challenge-copy";
import { GuestTopBar } from "@/features/play/challenge/GuestTopBar";
import type { Viewer } from "@/lib/auth/viewer";
import { getFlags } from "@/lib/flags";
import { chromeModeFor, getShellSession } from "@/lib/shell/get-shell-session";

export function viewerCard(viewer: Viewer, pool: "BULLET" | "BLITZ" | "RAPID"): AcceptViewerCard {
  const r = viewer.ratings?.find((x) => x.pool === pool);
  const rating = r && r.source !== "default" ? ratingText({ rating: Math.round(r.rating), provisional: r.games < 5 }) : "";
  return { name: viewer.user.name, initials: initialsOf(viewer.user.name), avatarUrl: viewer.user.avatarUrl, rating };
}

export async function framed(viewer: Viewer | null, returnTo: string, screen: React.ReactNode): Promise<React.ReactNode> {
  const mode = chromeModeFor(await getShellSession(), await getFlags(viewer));
  if (mode === "shell") return screen;
  return (
    <ViewportStage topbarAlways topbar={<GuestTopBar returnTo={returnTo} signedIn={viewer !== null} />}>
      {screen}
    </ViewportStage>
  );
}
