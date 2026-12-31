"use client";

// The install popovers (phase-11 plan §4 S22): desktop Chromium (board V3PwaInstall: 340 px, beside the navigation at
// `left: 232px; top: 72px` with a left-pointing arrow; rail mode `left: 76px; top: 56px`) and iPad Safari (board
// V3iPadPPwaInstall: 380 px at `right: 16px; top: 88px`, the arrow pointing up at Safari's Share button, hint "Share is
// at the top right of Safari"). Non-modal `role="dialog"` named by its h2; focus moves to the primary action on open and
// back on close; Esc = "Not now".
import { useRef } from "react";
import { cn } from "@/lib/utils";
import {
  ChromiumInstallBody,
  DIALOG_BOX,
  escapeToNotNow,
  INSTALL_COPY,
  useDialogFocus,
  type ChromiumInstallBodyProps,
} from "./InstallCard";
import { HINT_CLASS, IosInstallSteps, ShareGlyph, type IosInstallStepsProps } from "./IosInstallSheet";

const ARROW = "pointer-events-none absolute size-3 rotate-45 border-cb-border-strong bg-cb-surface";

type ChromiumProps = { variant: "chromium"; className?: string } & Omit<ChromiumInstallBodyProps, "titleId">;
type IpadProps = { variant: "ipad"; className?: string; autoFocus?: boolean } & Omit<IosInstallStepsProps, "titleId" | "Title">;

export function InstallPopover(props: ChromiumProps | IpadProps) {
  const titleId = "pwa-install-title";
  if (props.variant === "chromium") {
    const { variant, className, ...body } = props;
    void variant;
    return (
      <div
        role="dialog"
        aria-labelledby={titleId}
        data-testid="pwa-install"
        data-platform="chromium"
        data-state={body.state}
        onKeyDown={escapeToNotNow(body.onNotNow, body.state === "installing")}
        className={cn(
          DIALOG_BOX,
          "fixed z-(--cb-z-popover) flex w-[340px] max-w-[calc(100vw-24px)] flex-col gap-3 p-[18px]",
          "top-[72px] left-[calc(var(--rc-nav-w,0px)+12px)] rail:top-[56px] tabbar:top-[calc(var(--safe-top,0px)+var(--rc-top-bar,44px)+12px)]",
          className,
        )}
      >
        <span aria-hidden="true" className={cn(ARROW, "top-[22px] -left-[7px] border-b border-l tabbar:hidden")} />
        <ChromiumInstallBody titleId={titleId} {...body} />
      </div>
    );
  }
  const { variant, className, autoFocus = true, ...steps } = props;
  void variant;
  return <IpadPopover className={className} autoFocus={autoFocus} titleId={titleId} {...steps} />;
}

function IpadPopover({
  className,
  autoFocus,
  titleId,
  ...steps
}: { className?: string; autoFocus: boolean; titleId: string } & Omit<IosInstallStepsProps, "titleId" | "Title">) {
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box, autoFocus);
  return (
    <div
      ref={box}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-testid="pwa-install"
      data-platform="ipad"
      onKeyDown={escapeToNotNow(steps.onNotNow, false)}
      className={cn(
        DIALOG_BOX,
        "fixed z-(--cb-z-popover) flex w-[380px] max-w-[calc(100vw-32px)] flex-col gap-3.5 p-[18px] outline-none",
        "top-[calc(var(--safe-top,0px)+var(--rc-top-bar,52px)+12px)] right-4",
        className,
      )}
    >
      <span aria-hidden="true" className={cn(ARROW, "-top-[7px] right-[34px] border-t border-l")} />
      <p className={HINT_CLASS}>
        <ShareGlyph />
        {INSTALL_COPY.ipadHint}
      </p>
      <IosInstallSteps titleId={titleId} {...steps} />
    </div>
  );
}
