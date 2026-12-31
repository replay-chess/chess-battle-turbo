// The cookie consent bar's markup (phase-11 plan §4 S21; boards V3CookieConsent, V3iPhoneCookie, V3iPadPCookie; owner
// WP-G), shared by the live bar (./ConsentBar.tsx, a lazy chunk) and the app shell's server-rendered room holder
// (./ConsentSlotReserve.tsx, verify-2 UI M3): one source, so the two boxes are the same height at every width.
import type React from "react";
import { Cookie } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const CONSENT_BAR_TEXT =
  "We use essential cookies to run ReplayChess. Analytics (PostHog) and error replay stay off unless you allow them.";

export type Placement = "slot" | "fixed" | "card";

type ConsentBarViewProps = {
  placement: Placement;
  compact: boolean;
  ref?: React.Ref<HTMLDivElement>;
  /**
   * The server-rendered room holder of the app shell (ConsentSlotReserve): the same box, hidden from everyone (no
   * region, no test ids, no handlers), so the live bar can take its place without moving the page.
   */
  reserve?: boolean;
  onAccept?: () => void;
  onReject?: () => void;
  onPreferences?: () => void;
};

/** The bar's markup, shared by the live bar and the app shell's reserve (identical boxes, verify-2 UI M3). */
export function ConsentBarView({ placement, compact, ref, reserve = false, onAccept, onReject, onPreferences }: ConsentBarViewProps) {
  const live = !reserve;
  return (
    <div
      ref={ref}
      role={live ? "region" : undefined}
      aria-label={live ? "Cookie consent" : undefined}
      data-testid={live ? "consent-bar" : undefined}
      data-placement={live ? placement : undefined}
      className={cn(
        live && "rc-consent-enter",
        "bg-cb-surface text-cb-text",
        placement === "card" || (placement === "slot" && compact)
          ? cn("border border-cb-border-strong p-4", placement === "card" ? "rc-consent-card shadow-modal" : "rc-consent-slot-card")
          : "border-t border-cb-border-strong px-6 py-3.5 shadow-[0_-4px_16px_rgba(0,0,0,0.06)] max-[700px]:px-4",
        placement === "fixed" && "rc-consent-fixed",
      )}
    >
      <div
        className={cn(
          "mx-auto flex max-w-[1180px] gap-3",
          compact ? "flex-col" : "items-center gap-6 max-[1000px]:flex-col max-[1000px]:items-stretch max-[1000px]:gap-3",
        )}
      >
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span aria-hidden="true" data-rc-consent-icon="" className="flex pt-0.5 text-cb-text-soft [&_svg]:size-[18px]">
            <Cookie />
          </span>
          <p className="m-0 text-sm leading-normal">
            {CONSENT_BAR_TEXT}{" "}
            <button
              type="button"
              onClick={onPreferences}
              tabIndex={live ? undefined : -1}
              data-testid={live ? "consent-preferences-open" : undefined}
              className="tap-target inline cursor-pointer bg-transparent p-0 text-sm text-cb-text underline decoration-current/25 underline-offset-3 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cb-text"
            >
              Preferences
            </button>
          </p>
        </div>
        <div
          className={cn(
            "grid shrink-0 grid-cols-2 gap-2",
            compact ? "w-full" : "w-[380px] max-[1000px]:w-full",
          )}
        >
          <Button type="button" variant="primary" onClick={onReject} tabIndex={live ? undefined : -1} data-testid={live ? "consent-reject" : undefined} className="min-w-0 whitespace-normal px-3">
            Reject non-essential
          </Button>
          <Button type="button" variant="primary" onClick={onAccept} tabIndex={live ? undefined : -1} data-testid={live ? "consent-accept" : undefined} className="min-w-0 whitespace-normal px-3">
            Accept all
          </Button>
        </div>
      </div>
    </div>
  );
}
