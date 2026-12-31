"use client";

// The Chromium install prompt's body (phase-11 plan §4 S22; boards V3PwaInstall and V3AndroidPwaInstall, states `prompt`
// and `installing`): the app icon, "Install ReplayChess", the host, the offline line, "Not now" / "Install". The
// desktop popover (InstallPopover) and the Android bottom card (`InstallCard`) draw the same body; `installed` and
// `snoozed` are toasts (InstallPromptRoot). Presentational: the root passes the state and the actions; the dev route
// /dev/ui/p11/pwa-install renders every state.
//
// The card (Android): `role="dialog"` (non-modal), left/right 12 px, above the tab bar (the board's `bottom: 176px`
// clears V3AndroidPlayHub's own bottom controls; on every other (app) page the tab bar is the bottom edge, as for the
// update card). Esc = Not now; focus moves to Install on open and back to where it was on close (useDialogFocus).
import { useEffect, useRef } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { INSTALL_COPY } from "./install-copy";

export { INSTALL_COPY };

export type ChromiumInstallState = "prompt" | "installing";

/** The 44 px app icon of every install prompt (decorative: the h2 names the app). */
export function InstallAppIcon() {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a 96 px static icon from /public; next/image adds nothing here
    <img src="/icons/icon-96x96.png" alt="" width={44} height={44} className="size-11 shrink-0" />
  );
}

/** Wraps the h2 (the modal sheet passes Radix's `DialogTitle asChild`, which then names the dialog itself). */
export type TitleWrap = React.ComponentType<{ children: React.ReactElement }>;

/** The icon, the h2 and one line under it (the host for Chromium, the "Three taps" line for iOS). */
export function InstallHeader({ titleId, title, sub, Wrap }: { titleId: string; title: string; sub: string; Wrap?: TitleWrap }) {
  const h2 = (
    // Wrapped, the h2 carries no id of its own: Radix's title gives it the id the dialog's aria-labelledby points at
    // (an `id={undefined}` prop would override it in the slot merge).
    <h2 {...(Wrap ? {} : { id: titleId })} className="m-0 text-[1.0625rem] leading-snug font-medium text-cb-text">
      {title}
    </h2>
  );
  return (
    <div className="flex items-center gap-3">
      <InstallAppIcon />
      <div className="flex min-w-0 flex-col">
        {Wrap ? <Wrap>{h2}</Wrap> : h2}
        <span className="text-[0.8125rem] leading-snug text-cb-text-secondary">{sub}</span>
      </div>
    </div>
  );
}

/**
 * Non-modal dialog focus (S22 "Components"): on open, focus moves to `initial`; on close it goes back to the element
 * that had it, if that is still on the page.
 */
export function useDialogFocus(initial: React.RefObject<HTMLElement | null>, enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    initial.current?.focus({ preventScroll: true });
    return () => {
      if (previous && previous.isConnected && previous !== document.body) previous.focus({ preventScroll: true });
    };
  }, [initial, enabled]);
}

export type ChromiumInstallBodyProps = {
  state: ChromiumInstallState;
  /** The site's host ("playchess.tech"; the dev host on dev). */
  host: string;
  onInstall: () => void;
  onNotNow: () => void;
  titleId: string;
  /** Demo frames on the dev route do not take focus. */
  autoFocus?: boolean;
};

export function ChromiumInstallBody({ state, host, onInstall, onNotNow, titleId, autoFocus = true }: ChromiumInstallBodyProps) {
  const installRef = useRef<HTMLButtonElement>(null);
  useDialogFocus(installRef, autoFocus);
  const busy = state === "installing";
  return (
    <>
      <InstallHeader titleId={titleId} title={INSTALL_COPY.title} sub={host} />
      <p className="m-0 text-sm leading-[1.55] text-cb-text-secondary">{INSTALL_COPY.body}</p>
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" onClick={onNotNow} data-testid="pwa-install-not-now">
          {INSTALL_COPY.notNow}
        </Button>
        <Button
          ref={installRef}
          onClick={onInstall}
          loading={busy}
          iconStart={<Download aria-hidden="true" />}
          // The grid column fixes the width, so the label can change in place; "Waiting for your browser…" is wider
          // than half the card and wraps inside the button instead of overflowing.
          className="px-3 py-1 text-center leading-tight whitespace-normal"
          data-testid="pwa-install-install"
        >
          {busy ? INSTALL_COPY.installing : INSTALL_COPY.install}
        </Button>
      </div>
    </>
  );
}

/** Esc = "Not now" (S22 "Interactions"), for the non-modal prompts. */
export function escapeToNotNow(onNotNow: () => void, busy: boolean) {
  return (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || busy) return;
    e.stopPropagation();
    onNotNow();
  };
}

export const DIALOG_BOX =
  "border border-cb-border-strong bg-cb-surface text-cb-text shadow-dialog motion-safe:animate-rc-pop";

/** The Android bottom card (board V3AndroidPwaInstall). */
export function InstallCard({
  className,
  ...body
}: Omit<ChromiumInstallBodyProps, "titleId"> & { className?: string }) {
  const titleId = "pwa-install-title";
  return (
    <div
      role="dialog"
      aria-labelledby={titleId}
      data-testid="pwa-install"
      data-platform="android"
      data-state={body.state}
      onKeyDown={escapeToNotNow(body.onNotNow, body.state === "installing")}
      className={cn(
        DIALOG_BOX,
        "fixed right-3 left-3 z-(--cb-z-popover) flex flex-col gap-3 p-[18px] motion-safe:animate-[rc-in-bottom_240ms_cubic-bezier(0.2,0.8,0.2,1)]",
        "bottom-[calc(var(--rc-bottom-bar,56px)+var(--safe-bottom,0px)+12px)]",
        // Wider than a phone (an Android tablet): a 380 px card beside the navigation.
        "min-[601px]:right-auto min-[601px]:left-[calc(var(--rc-nav-w,0px)+12px)] min-[601px]:w-[380px]",
        className,
      )}
    >
      <ChromiumInstallBody titleId={titleId} {...body} />
    </div>
  );
}
