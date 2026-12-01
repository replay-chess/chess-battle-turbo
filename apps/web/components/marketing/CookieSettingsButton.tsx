"use client";

// The footer's "Cookie settings" entry (phase-11 plan §4.0, D6): opens the consent preferences through
// `openCookieSettings()` (components/consent/open-cookie-settings.ts, the light module; WP-G's ConsentRoot renders the
// dialog). Rendered only when NEXT_PUBLIC_CONSENT_BAR is on.
import { openCookieSettings } from "@/components/consent/open-cookie-settings";
import { cn } from "@/lib/utils";

export function CookieSettingsButton({ className }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={() => openCookieSettings()}
      className={cn(
        "inline-flex min-h-11 cursor-pointer items-center bg-transparent p-0 text-inherit underline decoration-current/25 underline-offset-3 hover:decoration-current",
        className,
      )}
    >
      Cookie settings
    </button>
  );
}
