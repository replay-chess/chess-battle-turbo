"use client";
// The hub's footer (phase-09 plan §4.1; board V3PlayHub `.pfoot`): the 48 px primary CTA ("Creating game…" while a
// create is in flight) and the note line (hidden on short screens, `.tall`). Disabled offline ("Needs a connection"),
// in `limit`, on Online while a live game is in progress, and until the page has hydrated (`pending`, fix-r5 F13). The
// Online CTA prefetches /play/online on intent.
import { Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RetryCountdown } from "@/components/system/RetryCountdown";
import { ctaLoadingLabel } from "./hub-copy";

export function HubCta({
  label,
  note,
  busy,
  disabled,
  disabledNote,
  notice = null,
  onClick,
  pending = false,
  onIntent,
  rateLimited,
  onRateReady,
}: {
  label: string;
  note: string;
  busy: boolean;
  disabled: boolean;
  /** Replaces the note while the CTA is disabled for a reason the member should read. */
  disabledNote: string | null;
  /** fix-r6: replaces the note on an ENABLED CTA with something the member should read (a live game's clock runs). */
  notice?: string | null;
  onClick: () => void;
  /**
   * Not hydrated yet (fix-r5 F13, lib/hooks/useHydrated.ts): the server's button has no handler, so it renders disabled
   * with the pending look and a click is never lost; the label stays (nothing is being created).
   */
  pending?: boolean;
  /** Hover / focus (the Online prefetch). */
  onIntent?: () => void;
  /** A 429 from the create request: the countdown row under the CTA. */
  rateLimited: unknown;
  onRateReady: () => void;
}) {
  return (
    <div className="hub-foot" data-testid="hub-foot">
      <Button
        variant="primary"
        size="lg"
        block
        loading={busy}
        loadingLabel={ctaLoadingLabel(pending)}
        disabled={disabled || pending}
        aria-busy={pending || undefined}
        data-pending={pending ? "" : undefined}
        iconStart={busy ? undefined : <Play aria-hidden="true" />}
        onClick={onClick}
        onPointerEnter={onIntent}
        onFocus={onIntent}
        data-testid="hub-cta"
      >
        {label}
      </Button>
      {rateLimited ? <RetryCountdown error={rateLimited} onReady={onRateReady} data-testid="hub-retry" /> : null}
      <span className={disabledNote || notice ? "hub-soft hub-note" : "hub-soft hub-note hub-tall"} data-testid="hub-cta-note" data-notice={!disabledNote && notice ? "" : undefined}>
        {disabledNote ?? notice ?? note}
      </span>
    </div>
  );
}
