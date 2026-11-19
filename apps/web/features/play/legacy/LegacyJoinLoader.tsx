"use client";
// Loads the legacy friend-invite join screen on demand (phase-09 plan §9.5): `/join/[code]` serves both link formats
// from one segment, and only a legacy cuid with `play-hub-v3` off renders the old screen, so its client code (motion,
// chess.js, the old board, the marketing Navbar) stays out of the page's first load for challenge codes.
import dynamic from "next/dynamic";

const LegacyJoinPage = dynamic(() => import("./LegacyJoinPage").then((m) => m.LegacyJoinPage), {
  loading: () => (
    <div className="flex min-h-screen items-center justify-center bg-cb-bg" aria-busy="true">
      <div className="size-12 animate-spin rounded-full border-2 border-cb-border-strong border-t-cb-text" />
    </div>
  ),
});

export function LegacyJoinLoader({ gameReferenceId }: { gameReferenceId: string }) {
  return <LegacyJoinPage gameReferenceId={gameReferenceId} />;
}
