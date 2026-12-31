"use client";

/**
 * The marketing nav's right side (P8 plan D8-1, D8-21; P11 plan §4 `AuthHint`): signed out → "Sign In" + "Start
 * Free Trial"; signed in → "Play" (or "Home" on the positions catalogue, V3TryCatalogue) + the initials disc.
 *
 * It reads the client hint (`__client_uat` + the unverified `md`/`ini`/`usn` claims) through `useClientHint()`: no
 * request, no Clerk import. The server HTML is the signed-out variant; after hydration the signed-in variant swaps in
 * inside the same fixed box (`w-[236px]`, `h-11`), so nothing shifts. On phones (≤ 600 px) only the first button shows.
 *
 * The disc is the member's account entry: a link to `/profile` (the own profile: `/@me` with `account-v3`, the legacy
 * `/profile/{ref}` without), as the marketing AuthHint's and the static frames' (phase-11 plan S16: "the account button
 * is a plain link to /profile, no menu, no Clerk"); the app shell there has the account menu and Sign Out. It used to
 * be a decorative disc, so a signed-in member had no way to their account from a Learn page (staging pass 8-9-11 m2).
 * Client-side only: the page reads no session on the server.
 */
import Link from "next/link";
import { UserRound } from "lucide-react";
import { useClientHint } from "@/components/learn/useVisitor";
import { AccountMenu } from "@/components/marketing/AccountMenu";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type AuthHintProps = {
  /** The signed-in primary button: "Play" → /play (default) or "Home" → /home (V3TryCatalogue). */
  signedInCta?: "play" | "home";
  /** Where Sign In returns to (`redirect_url`); default: the sign-in page's own default. */
  returnTo?: string;
  /** Forces a variant (the /dev/ui gallery); default: the cookie hint. */
  preview?: "signed-out" | "signed-in";
  className?: string;
};

const BOX =
  "ml-auto flex h-11 w-[236px] shrink-0 items-center justify-end gap-2.5 [@media(max-width:600px)]:w-auto [@media(max-width:600px)]:min-w-[92px]";
const SMALL = "min-h-9 pointer-coarse:min-h-11";

export function AuthHint({ signedInCta = "play", returnTo, preview, className }: AuthHintProps) {
  const hint = useClientHint();
  const signedIn = preview ? preview === "signed-in" : hint.signedIn;
  if (!signedIn) {
    const signIn = returnTo ? `/sign-in?redirect_url=${encodeURIComponent(returnTo)}` : "/sign-in";
    return (
      <div className={cn(BOX, className)} data-testid="mkt-auth" data-state="signed-out">
        <Button asChild variant="secondary" size="sm" className={SMALL}>
          <Link href={signIn} prefetch={false} data-testid="mkt-auth-sign-in">
            Sign In
          </Link>
        </Button>
        <Button asChild size="sm" className={cn(SMALL, "[@media(max-width:600px)]:hidden")}>
          <Link href="/pricing" prefetch={false} data-testid="mkt-auth-trial">
            Start Free Trial
          </Link>
        </Button>
      </div>
    );
  }
  const home = signedInCta === "home";
  return (
    <div className={cn(BOX, className)} data-testid="mkt-auth" data-state="signed-in">
      <Button asChild size="sm" className={SMALL}>
        <Link href={home ? "/home" : "/play"} prefetch={false} data-testid="mkt-auth-primary">
          {home ? "Home" : "Play"}
        </Link>
      </Button>
      {/* fix-r16 item 3: the disc opens the account menu (Your Profile, Sign Out). */}
      <AccountMenu
        label="Account menu"
        className="tap-target inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-cb-border-strong bg-cb-fill font-mono text-label text-cb-text-soft"
      >
        <span aria-hidden="true" data-testid="mkt-auth-avatar">
          {(!preview && hint.initials) || <UserRound className="size-4" />}
        </span>
      </AccountMenu>
    </div>
  );
}
