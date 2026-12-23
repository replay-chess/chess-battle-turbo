// /review/[ref]/coach not found (phase-07 plan §4.2.7, §11.1): a game that does not exist, a game the viewer did not
// play and a coach that is switched off give the same answer, so a game's existence is never revealed.
import Link from "next/link";
import { EmptyState } from "@/components/ui/empty-state";
import type { Metadata } from "next";

// fix-r15 item 3: Next writes <meta name="robots" content="noindex"> on every 404 itself; a robots value here was a second tag.
export const metadata: Metadata = { robots: null };

export default function CoachNotFound() {
  return (
    <div className="flex min-h-[60dvh] items-center justify-center p-6" data-testid="coach-not-found">
      <EmptyState
        title="We Couldn’t Find That Game"
        body="The link may be wrong, or this game isn’t one of yours."
        primary={
          <Link
            href="/games"
            className="inline-flex min-h-11 items-center justify-center bg-cb-accent px-4 text-sm font-medium text-cb-accent-fg hover:bg-cb-accent-hover"
          >
            Back to My Games
          </Link>
        }
      />
    </div>
  );
}
