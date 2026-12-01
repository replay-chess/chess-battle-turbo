// The signed-out header of the accept page (phase-09 plan §4.6, board V3ChallengeAcceptGuest `.tn`): ReplayChess ·
// Coaching · Learn · Blog · Pricing · Sign In · Start Free Trial. Both auth buttons carry the challenge as
// `redirect_url`, so the visitor comes straight back to the same card. The trial starts from the paywall the rest of
// the app uses (`/pricing?reason=required&redirect_url=…`): this base has no `/sign-up` page. Signed-in non-members
// (the paywalled card) get the same header without its two buttons (the card carries the action for their reason). Server-compatible: links only.
import Link from "next/link";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { paywallUrlFor } from "@/lib/auth/membership";
import "./challenge.css";

export function GuestTopBar({ returnTo, signedIn }: { returnTo: string; signedIn: boolean }) {
  const back = encodeURIComponent(returnTo);
  return (
    <header className="ch-tn" data-testid="marketing-header">
      <Link className="ch-tn__logo" href="/" aria-label="ReplayChess home">
        <Image src="/chess-logo-bnw.png" alt="" width={28} height={28} priority />
        <span style={{ fontFamily: "var(--font-instrument-serif, 'Instrument Serif'), Georgia, serif", fontSize: "1.375rem", lineHeight: 1 }}>ReplayChess</span>
      </Link>
      <nav className="ch-tn__links" aria-label="Main">
        <Link href="/#how">Coaching</Link>
        <Link href="/legends">Learn</Link>
        <Link href="/blog">Blog</Link>
        <Link href="/pricing">Pricing</Link>
      </nav>
      {/* Signed-in non-members get the paywalled card's own action (trial or renew, by their reason), so the header offers
          none: the same rule as /s (ShareTopNav). A trial button here was wrong for a lapsed or trial-used member and
          disagreed with /s (verify-1 UI #5). */}
      {signedIn ? null : (
        <div className="ch-tn__r">
          <Button asChild variant="secondary" size="sm" className="ch-tn__signin">
            <Link href={`/sign-in?redirect_url=${back}`}>Sign In</Link>
          </Button>
          <Button asChild variant="primary" size="sm">
            <Link href={paywallUrlFor("trial_available", returnTo)}>Start Free Trial</Link>
          </Button>
        </div>
      )}
    </header>
  );
}
