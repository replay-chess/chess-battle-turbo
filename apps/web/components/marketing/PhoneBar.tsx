"use client";

// The phone header (phase-11 plan §4.0 P/A; V3iPhoneLanding, V3iPhonePricing): on `/` the logo + "Sign In" (or
// "Play"); on a sub-page a back-arrow title bar ("Pricing") whose back button returns to the previous page of this
// site, else to `/`. A client island for `usePathname()` and `history.back()`. Both end with the section menu
// (./PhoneMenu.tsx), so Coaching, Learn, Blog and Pricing are one tap away on a phone too.
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AuthHint } from "./AuthHint";
import { phoneTitleFor } from "./nav";
import { PhoneMenu } from "./PhoneMenu";

export function PhoneBar({ logo, title: titleOverride }: { logo: React.ReactNode; /** Overrides the path's title (null: none). */ title?: string | null }) {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const title = titleOverride === undefined ? phoneTitleFor(pathname) : titleOverride;
  if (!title) {
    return (
      <div className="flex h-11 items-center gap-2 px-1">
        {logo}
        <span className="flex-auto" />
        <AuthHint />
        <PhoneMenu />
      </div>
    );
  }
  return (
    <div className="flex h-11 items-center gap-2 px-1">
      <Link
        href="/"
        aria-label="Back"
        className="flex size-11 items-center justify-center text-cb-text"
        onClick={(e) => {
          const sameSite = typeof document !== "undefined" && document.referrer.startsWith(window.location.origin);
          if (sameSite && window.history.length > 1) {
            e.preventDefault();
            router.back();
          }
        }}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M15 6l-6 6 6 6" />
        </svg>
      </Link>
      <span className="flex-auto text-center font-mono text-label font-medium uppercase tracking-[0.12em] text-cb-text-soft">{title}</span>
      <PhoneMenu />
    </div>
  );
}
