// /review/[ref]/coach layout (phase-07 plan §5.2, D18, §11.1): the coach's own gate, before this segment's loading.tsx
// streams (P2 FIX-A, T17), so the redirect and the 404 are real ones. The review layout above already ran the review
// gate (sign-in, onboarding, `review-v3`) and the existence check (a missing game and someone else's game are the
// same 404) and mounted RealtimeBoot; this one adds what only the coach needs: a member (a lapsed member who may read
// reviews under `review-lapsed-read` is still sent to the paywall here, D18) and the `coach` flag (off → 404).
// It also checks that the viewer PLAYED the game: an admin passes the review layout's support-read check, but the
// coach is only for a player (§11.1 "admin: 200 if a player, else 404"), and that 404 must come before loading.tsx
// streams a 200. The read is React-cached, so the page's loader reuses it. A finished game too short to review goes to
// its review page (features/review/too-short.server.ts), which shows the board and "too short to review".
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { coachGate } from "@/app/(app)/coach/gate";
import { effectiveAnalysisStatus, tooShortTarget } from "@/features/review/too-short.server";
import { coachGameForRender } from "@/lib/coach/context.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const metadata: Metadata = { title: "Ask the Coach", robots: { index: false, follow: false } };

export default async function ReviewCoachLayout({ children, params }: { children: React.ReactNode; params: Promise<{ ref: string }> }) {
  const [{ viewer }, { ref }] = await Promise.all([coachGate(), params]);
  const game = await coachGameForRender(viewer.id, ref);
  if (!game) notFound();
  // A finished game too short to review never gets one: the review page says so (2026-12-04 staging; no dead wait).
  const target = game.analysis.status === "none" ? tooShortTarget(ref, game.analysis.status, await effectiveAnalysisStatus(rawDb(prisma), ref)) : null;
  if (target) redirect(target);
  return children;
}
