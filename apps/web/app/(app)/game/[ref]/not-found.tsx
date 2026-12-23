// A game that does not exist, or one the viewer may not see (plan 4.7): same answer, so existence is not leaked.
// Phase 11 (phase-11 plan §4 S16 `missing_game`; board V3Error404; owner WP-D): with NEXT_PUBLIC_PUBLIC_V3 on, the v3
// "Game Not Found" in the shell; off, today's page below, unchanged.
import Link from "next/link";
import { NotFoundBody } from "@/components/system/NotFoundBody";
import { NotFoundPath } from "@/components/system/NotFoundPath";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import type { Metadata } from "next";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { robots: null };

export default function GameNotFound() {
  if (PUBLIC_V3) {
    return <NotFoundBody kind="missing_game" pathLine={<NotFoundPath prefix="Game" variant="missing_game" />} data-testid="game-not-found" />;
  }
  return (
    <div
      style={{ minHeight: "60dvh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}
      data-testid="game-not-found"
    >
      <div style={{ maxWidth: 420, display: "flex", flexDirection: "column", gap: 12 }}>
        <h1 className="font-serif text-3xl leading-tight text-cb-text">This game doesn’t exist</h1>
        <p className="text-sm text-cb-text-soft">It may have been cancelled, or the link is wrong.</p>
        <Link
          href="/play"
          className="inline-flex min-h-11 items-center justify-center self-start bg-cb-accent px-4 text-sm font-medium text-cb-accent-fg hover:bg-cb-accent-hover"
        >
          Back to Play
        </Link>
      </div>
    </div>
  );
}
