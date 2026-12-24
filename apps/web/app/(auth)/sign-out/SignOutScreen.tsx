"use client";

// fix-r16 item 3: signs the session out. Opened from this site's own account menu (a same-origin referrer) it signs
// out at once; opened from anywhere else (a link on another site) it asks first, so a third party cannot sign a member
// out with a link. Signed out already → "/".
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useAuth, useClerk } from "@clerk/nextjs";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { signOutEverywhere, type SignOutClerk } from "@/lib/auth/sign-out";

function fromThisSite(): boolean {
  try {
    return document.referrer !== "" && new URL(document.referrer).origin === window.location.origin;
  } catch {
    return false;
  }
}

export function SignOutScreen() {
  const clerk = useClerk();
  const { isLoaded, isSignedIn } = useAuth();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  const ran = useRef(false);

  const signOut = async () => {
    setBusy(true);
    await signOutEverywhere(clerk as unknown as SignOutClerk, { redirectUrl: "/", queryClient });
  };

  useEffect(() => {
    if (!isLoaded || ran.current) return;
    ran.current = true;
    if (!isSignedIn) {
      window.location.replace("/");
      return;
    }
    if (fromThisSite()) void signOut();
    else setAsk(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when Clerk has loaded
  }, [isLoaded, isSignedIn]);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-cb-bg px-4" data-testid="sign-out-page">
      <div className="flex w-full max-w-sm flex-col gap-4 border border-cb-border bg-cb-surface p-6">
        <h1 className="m-0 font-serif text-2xl text-cb-text">{ask ? "Sign out of ReplayChess?" : "Signing you out…"}</h1>
        {ask ? (
          <div className="flex gap-2.5">
            <Button onClick={() => void signOut()} loading={busy} loadingLabel="Signing out…" data-testid="sign-out-confirm">
              Sign Out
            </Button>
            <Button asChild variant="secondary">
              <Link href="/" prefetch={false}>
                Cancel
              </Link>
            </Button>
          </div>
        ) : (
          <p role="status" className="m-0 text-ui text-cb-text-soft">
            One moment. You will land on the home page.
          </p>
        )}
      </div>
    </main>
  );
}
