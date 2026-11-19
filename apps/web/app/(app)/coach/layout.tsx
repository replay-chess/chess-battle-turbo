// /coach layout (phase-07 plan §4.3, §5.4): noindex metadata and the gate (sign-in, membership, the `coach` flag), before
// the segment's loading.tsx streams, so a redirect or a 404 is a real one (P2 FIX-A, T17). It also mounts RealtimeBoot
// with a socket token minted in this render (the coach screen listens to `entitlement:changed` and `analysis:done`).
import type { Metadata } from "next";
import { serverBuildId } from "@/lib/api/context";
import { RealtimeBoot } from "@/lib/realtime/RealtimeBoot";
import { createMetadata } from "@/lib/seo";
import { coachGate, coachSocketToken } from "./gate";

export const metadata: Metadata = createMetadata({
  title: "Ask the Coach",
  description: "Questions about your recent games, answered and checked against the engine.",
  path: "/coach",
  noIndex: true,
});

export default async function CoachLayout({ children }: { children: React.ReactNode }) {
  const { viewer } = await coachGate();
  const token = await coachSocketToken(viewer);
  return (
    <>
      <RealtimeBoot token={token} buildId={serverBuildId()} />
      {children}
    </>
  );
}
