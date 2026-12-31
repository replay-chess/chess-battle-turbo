"use client";

// The iOS install steps (phase-11 plan §4 S22; boards V3iPhonePwaInstall and V3iPadPPwaInstall, state `steps`):
// "Add ReplayChess to Your Home Screen", three step buttons (Tap Share · Choose Add to Home Screen · Tap Add) and
// "Not now" / "Got it". `IosInstallSteps` is the body; the iPhone draws it in a modal bottom sheet (`IosInstallSheet`:
// scrim, focus trap, drag handle `aria-hidden`, hint "Share is in the bar below"); the iPad draws it in a popover under
// Safari's Share button (InstallPopover `variant="ipad"`). The `dismissed` toast is InstallPromptRoot's.
//
// The steps are a roving group: one tab stop, ←/→ (and ↑/↓) move, `aria-current="step"` on the current one. They
// advance by themselves every 3 s until the member touches the sheet (a pointer or a key inside it) or picks a step;
// never under `prefers-reduced-motion`.
import { useEffect, useRef, useState } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { INSTALL_COPY, InstallHeader, type TitleWrap } from "./InstallCard";

export const IOS_STEPS = [
  { title: "Tap Share", sub: "The square with an arrow in Safari’s toolbar." },
  { title: "Choose Add to Home Screen", sub: "Scroll the list if you don’t see it." },
  { title: "Tap Add", sub: "ReplayChess appears with your other apps." },
] as const;

/** Auto-advance period (the boards' 3 s). */
export const STEP_ADVANCE_MS = 3000;

function reducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** The Share glyph of the hints (Safari's square with an arrow). */
export function ShareGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3v12M7 8l5-5 5 5" />
      <path d="M5 12v8h14v-8" />
    </svg>
  );
}

export const HINT_CLASS =
  "m-0 flex items-center gap-1.5 font-mono text-[0.6875rem] leading-[1.3] font-medium tracking-[0.12em] text-cb-text-secondary uppercase";

export type IosInstallStepsProps = {
  titleId: string;
  onGotIt: () => void;
  onNotNow: () => void;
  /** Demo frames: the first step to show, and whether the steps advance by themselves. */
  initialStep?: 1 | 2 | 3;
  autoAdvance?: boolean;
  /** The modal sheet passes Radix's DialogTitle (asChild), so the dialog is named by the h2. */
  Title?: TitleWrap;
};

export function IosInstallSteps({ titleId, onGotIt, onNotNow, initialStep = 1, autoAdvance = true, Title }: IosInstallStepsProps) {
  const [step, setStep] = useState<number>(initialStep);
  const [auto, setAuto] = useState(autoAdvance);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!auto || reducedMotion()) return;
    const id = window.setInterval(() => setStep((s) => (s % IOS_STEPS.length) + 1), STEP_ADVANCE_MS);
    return () => window.clearInterval(id);
  }, [auto]);

  const pick = (n: number, focus = false) => {
    setAuto(false);
    setStep(n);
    if (focus) buttons.current[n - 1]?.focus();
  };

  const onStepKey = (e: React.KeyboardEvent, n: number) => {
    const last = IOS_STEPS.length;
    const next =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? (n % last) + 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? ((n + last - 2) % last) + 1
          : e.key === "Home"
            ? 1
            : e.key === "End"
              ? last
              : null;
    if (next == null) return;
    e.preventDefault();
    pick(next, true);
  };

  return (
    <div className="contents" onPointerDown={() => setAuto(false)} onKeyDown={() => setAuto(false)}>
      <InstallHeader titleId={titleId} title={INSTALL_COPY.iosTitle} sub={INSTALL_COPY.iosSub} Wrap={Title} />
      <ol className="m-0 flex list-none flex-col gap-1.5 p-0" aria-label="Steps">
        {IOS_STEPS.map((s, i) => {
          const n = i + 1;
          const current = n === step;
          return (
            <li key={s.title}>
              <button
                type="button"
                ref={(el) => {
                  buttons.current[i] = el;
                }}
                tabIndex={current ? 0 : -1}
                aria-current={current ? "step" : undefined}
                onClick={() => pick(n)}
                onKeyDown={(e) => onStepKey(e, n)}
                data-testid={`pwa-ios-step-${n}`}
                className="flex min-h-14 w-full cursor-pointer items-center gap-3 border border-cb-border-strong bg-cb-surface px-3 py-2 text-left text-cb-text hover:bg-cb-fill [-webkit-tap-highlight-color:transparent]"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-cb-accent font-mono text-[0.8125rem] transition-colors duration-150",
                    current ? "bg-cb-accent text-cb-accent-fg" : "bg-cb-surface text-cb-text",
                  )}
                >
                  {n}
                </span>
                <span className="flex flex-col leading-[1.3]">
                  <span className="font-medium">{s.title}</span>
                  <span className="text-[0.8125rem] text-cb-text-secondary">{s.sub}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" onClick={onNotNow} data-testid="pwa-install-not-now">
          {INSTALL_COPY.notNow}
        </Button>
        <Button onClick={onGotIt} data-testid="pwa-install-got-it">
          {INSTALL_COPY.gotIt}
        </Button>
      </div>
    </div>
  );
}

const SheetTitle = ({ children }: { children: React.ReactElement }) => <DialogPrimitive.Title asChild>{children}</DialogPrimitive.Title>;

/** The iPhone bottom sheet (board V3iPhonePwaInstall). Modal: Esc and a scrim tap are "Not now". */
export function IosInstallSheet({
  onGotIt,
  onNotNow,
  initialStep,
  autoAdvance,
}: Omit<IosInstallStepsProps, "titleId" | "Title">) {
  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) onNotNow();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-(--cb-z-dialog) bg-cb-scrim motion-safe:animate-rc-fade" />
        <DialogPrimitive.Content
          aria-modal="true"
          aria-describedby={undefined}
          // Focus lands on the sheet itself (Tab then reaches the current step): no focus ring on a step the member
          // did not choose, and the auto-advance is not stopped by the focus move.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus({ preventScroll: true });
          }}
          data-testid="pwa-install"
          data-platform="ios"
          className={cn(
            "fixed inset-x-0 bottom-0 z-(--cb-z-dialog) flex max-h-[90dvh] flex-col gap-3.5 overflow-y-auto border-t border-cb-border-strong bg-cb-surface px-4 pt-5 text-cb-text shadow-dialog outline-none",
            "pb-[calc(var(--safe-bottom,0px)+16px)] motion-safe:animate-rc-sheet",
            // Wider than a phone in landscape: a centred sheet.
            "min-[600px]:mx-auto min-[600px]:max-w-[480px] min-[600px]:border-x",
          )}
        >
          <span aria-hidden="true" className="block h-1 w-9 shrink-0 self-center rounded-full bg-cb-border-strong" />
          <IosInstallSteps titleId="pwa-install-title" Title={SheetTitle} onGotIt={onGotIt} onNotNow={onNotNow} initialStep={initialStep} autoAdvance={autoAdvance} />
          <p className={cn(HINT_CLASS, "justify-center")}>
            {INSTALL_COPY.phoneHint}
            <ShareGlyph />
          </p>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
