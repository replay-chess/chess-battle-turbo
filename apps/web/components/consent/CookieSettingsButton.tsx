"use client";

// "Cookie settings" (phase-11 plan §4 S21 state `gone`, §2.4 "Cookie settings", C-13; owner WP-G): reopens the cookie
// preferences from a surface outside the marketing footer: the account menu (`from="menu"`), P10's Settings › Account ›
// Privacy row (`from="settings"`), the help page. The marketing footer keeps its own styled entry
// (components/marketing/CookieSettingsButton.tsx, WP0-SHELL), which calls the same `openCookieSettings()`.
// Renders nothing when NEXT_PUBLIC_CONSENT_BAR is off (no consent UI exists then).
import { CONSENT_BAR } from "@/lib/p11/switches";
import { cn } from "@/lib/utils";
import { openCookieSettings, type CookieSettingsFrom } from "./open-cookie-settings";

export type CookieSettingsButtonProps = {
  from: CookieSettingsFrom;
  /** `text` (underlined, inline) or `row` (a full-width 44 px row for settings lists and menus). */
  variant?: "text" | "row";
  className?: string;
  children?: React.ReactNode;
};

export function CookieSettingsButton({ from, variant = "text", className, children }: CookieSettingsButtonProps) {
  if (!CONSENT_BAR) return null;
  return (
    <button
      type="button"
      onClick={() => openCookieSettings(from)}
      data-testid={`cookie-settings-${from}`}
      className={cn(
        "cursor-pointer bg-transparent text-cb-text [-webkit-tap-highlight-color:transparent]",
        variant === "text"
          ? "inline-flex min-h-11 items-center p-0 text-sm underline decoration-current/25 underline-offset-3 hover:decoration-current"
          : "flex min-h-11 w-full items-center justify-between gap-3 px-0 text-left text-body hover:bg-cb-fill",
        className,
      )}
    >
      {children ?? "Cookie settings"}
    </button>
  );
}
