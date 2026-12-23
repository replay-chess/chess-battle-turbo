// A `/join/<segment>` that is neither a challenge code nor a legacy game link (phase-09 plan §4.5 `unavailable`), with
// HTTP 404: the same screen as an unknown well-formed code, in the same chrome (verify-2 UI #1: a bare card without the
// guest header, board or Sign In, whose Find Another Game sent a guest to sign-in instead of `/`).
import { ChallengeAcceptScreen } from "@/features/play/challenge/ChallengeAcceptScreen";
import { getViewer } from "@/lib/auth/viewer";
import { framed, viewerCard } from "./frame";
import type { Metadata } from "next";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { robots: null };

export default async function JoinNotFound() {
  const viewer = await getViewer();
  return framed(
    viewer,
    "/play",
    <ChallengeAcceptScreen code="" dto={null} state="unavailable" viewer={viewer ? viewerCard(viewer, "BLITZ") : null} />,
  );
}
