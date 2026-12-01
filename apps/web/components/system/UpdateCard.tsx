"use client";

// The "New version available" card (phase-11 plan S23; board V3PwaUpdate `ready`, `refreshing`, `later`). Presentational:
// UpdatePromptRoot decides when it shows and passes the actions; the dev route /dev/ui/p11/pwa-update renders every
// state. `role="status"`, never takes focus (Tab reaches it after the main content).
//
// Placement (the board's CSS): sidebar mode, inside the sidebar column above the profile footer (left 12 px, bottom
// 16 px, 196 px wide); rail mode, just right of the 64 px rail (left 76 px, 280 px); tab-bar mode (phones, iPad
// portrait), a bottom card above the tab bar. `later` collapses to an "Update ready" button in the same spot.
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type UpdateCardState = "ready" | "refreshing" | "later";

export const UPDATE_COPY = {
  title: "A new version is ready",
  body: "Refreshing takes a second. Nothing you’re doing is lost.",
  refresh: "Refresh",
  refreshing: "Updating…",
  later: "Later",
  collapsed: "Update ready",
  inGame: "Update ready · installs after this game",
} as const;

const PLACE =
  "fixed z-(--cb-z-popover) left-3 bottom-4 w-[196px] rail:left-[calc(var(--rc-nav-w,64px)+12px)] rail:w-[280px] " +
  "tabbar:left-3 tabbar:right-3 tabbar:w-auto tabbar:bottom-[calc(var(--rc-bottom-bar,56px)+var(--safe-bottom,0px)+12px)]";

export function UpdateCard({
  state,
  onRefresh,
  onLater,
  onReopen,
  className,
}: {
  state: UpdateCardState;
  onRefresh: () => void;
  onLater: () => void;
  onReopen: () => void;
  /** Demo routes place the card inside their frame. */
  className?: string;
}) {
  if (state === "later") {
    return (
      <div role="status" className={cn(PLACE, className)} data-testid="pwa-update-later">
        <Button variant="secondary" size="sm" block onClick={onReopen} className="min-h-10 pointer-coarse:min-h-11 text-[0.8125rem]">
          <span aria-hidden="true" className="size-2 rounded-full bg-cb-accent" />
          {UPDATE_COPY.collapsed}
        </Button>
      </div>
    );
  }
  const busy = state === "refreshing";
  return (
    <div
      role="status"
      data-testid="pwa-update-card"
      data-state={state}
      className={cn(
        PLACE,
        "flex flex-col gap-2.5 border border-cb-border-strong bg-cb-surface p-3.5 text-cb-text shadow-dialog motion-safe:animate-[rc-pop_200ms_cubic-bezier(0.2,0.8,0.2,1)]",
        className,
      )}
    >
      <span className="flex items-center gap-2 text-sm font-medium">
        <RefreshCw aria-hidden="true" className="size-4 shrink-0" />
        {UPDATE_COPY.title}
      </span>
      <span className="text-[0.8125rem] leading-[1.4] text-cb-text-secondary">{UPDATE_COPY.body}</span>
      <Button block onClick={onRefresh} loading={busy} loadingLabel={UPDATE_COPY.refreshing}>
        {UPDATE_COPY.refresh}
      </Button>
      <Button variant="text" onClick={onLater} disabled={busy} className="min-h-9 self-center pointer-coarse:min-h-11">
        {UPDATE_COPY.later}
      </Button>
    </div>
  );
}
