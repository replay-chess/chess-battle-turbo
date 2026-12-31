"use client";

// The marketing header's right-hand side (phase-11 plan §4.0 `AuthHint`, D3). Signed out: "Sign In" + "Start Free
// Trial"; signed in (the cookie hint, lib/auth/auth-hint.ts): "Play" + the initials avatar → /profile. Also used by
// P8's signed-out catalogue chrome and P10's guest profile (through MarketingTopNav). No Clerk, no
// fetch: static pages stay static. The server snapshot is "signed out", so the HTML is the same for everyone and the
// signed-in variant appears on hydration; both variants hold the same box (no layout shift).
import Link from "next/link";
import { useSyncExternalStore } from "react";
import { SIGNED_OUT, authHintFromCookies, type AuthHint } from "@/lib/auth/auth-hint";
import { cn } from "@/lib/utils";
import { AccountMenu } from "./AccountMenu";
import { MKT_BTN_PRIMARY, MKT_BTN_SECONDARY } from "./styles";

let lastCookie: string | null = null;
let lastHint: AuthHint = SIGNED_OUT;

/** Same object while document.cookie is unchanged (useSyncExternalStore needs a stable snapshot). */
function snapshot(): AuthHint {
  const cookie = document.cookie;
  if (cookie !== lastCookie) {
    lastCookie = cookie;
    lastHint = authHintFromCookies(cookie);
  }
  return lastHint;
}

/** Cookies have no event of their own: re-read on focus, on tab return and (Chromium) on cookieStore changes. */
function subscribe(onChange: () => void): () => void {
  const store = (window as { cookieStore?: EventTarget }).cookieStore;
  window.addEventListener("focus", onChange);
  document.addEventListener("visibilitychange", onChange);
  store?.addEventListener("change", onChange);
  return () => {
    window.removeEventListener("focus", onChange);
    document.removeEventListener("visibilitychange", onChange);
    store?.removeEventListener("change", onChange);
  };
}

const serverSnapshot = () => SIGNED_OUT;

/** The signed-in hint for static pages (display only: never for access). */
export function useAuthHint(): AuthHint {
  return useSyncExternalStore(subscribe, snapshot, serverSnapshot);
}

/**
 * The header actions, responsive like the boards: desktop (≥ 1100 px) "Sign In" + "Start Free Trial" signed out,
 * "Play" + the avatar signed in; the iPad bar (640–1099 px) drops the trial button; the phone (< 640 px) shows one
 * text button ("Sign In" / "Play"). Both states sit in the same grid cell and the inactive one is hidden (visibility,
 * inert), so the box never changes size when the hint flips on hydration (CLS 0).
 */
export function AuthHint() {
  const hint = useAuthHint();
  const signedIn = hint.signedIn;
  const layer = (active: boolean) => cn("col-start-1 row-start-1 flex items-center justify-end gap-2.5", !active && "invisible");
  // .btn-s / .btn-p at 36 px on desktop and iPad (44 px on touch), a text button on the phone.
  const asText = "max-sm:min-h-11 max-sm:border-0 max-sm:bg-transparent max-sm:px-3 max-sm:font-medium max-sm:text-cb-text";
  return (
    <div className="grid" data-rc-auth-hint={signedIn ? "in" : "out"}>
      <div className={layer(!signedIn)} inert={signedIn}>
        <Link href="/sign-in" prefetch={false} className={cn(MKT_BTN_SECONDARY, "min-h-9 pointer-coarse:min-h-11", asText)}>
          Sign In
        </Link>
        <Link href="/sign-up?source=nav" prefetch={false} className={cn(MKT_BTN_PRIMARY, "hidden min-h-9 pointer-coarse:min-h-11 min-[68.75rem]:inline-flex")}>
          Start Free Trial
        </Link>
      </div>
      <div className={layer(signedIn)} inert={!signedIn}>
        <Link href="/play" prefetch={false} className={cn(MKT_BTN_PRIMARY, "min-h-9 pointer-coarse:min-h-11", asText, "max-sm:hover:bg-transparent")}>
          Play
        </Link>
        {/* fix-r16 item 3: the disc opens the account menu (Your Profile, Sign Out); the phone has them in PhoneMenu. */}
        <AccountMenu
          label={hint.username ? `Account menu, ${hint.username}` : "Account menu"}
          className="hidden size-11 items-center justify-center rounded-full text-cb-text sm:inline-flex"
        >
          <span
            aria-hidden="true"
            className="inline-flex size-8 items-center justify-center rounded-full border border-cb-border-strong bg-cb-fill font-mono text-[0.6875rem] text-cb-text-soft"
          >
            {hint.initials ?? (
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <circle cx="12" cy="8" r="4" />
                <path d="M4 21a8 8 0 0 1 16 0" />
              </svg>
            )}
          </span>
        </AccountMenu>
      </div>
    </div>
  );
}
