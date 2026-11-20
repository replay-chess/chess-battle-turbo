// The error pages' centred column (phase-11 plan §4 S16/S17 "Layout"; boards V3Error404 / V3Error500 `main`): lock
// mode (`data-rc-lock`: the document never scrolls; this region scrolls if a short screen needs it), the content
// centred with `justify-content: safe center` (never cut off at the top), padding 24 px 32 px (16 px on phones), gap
// 20 px (12 px at max-height 640 px), max width 560 px (404) or 520 px (500). Server-safe.
import { cn } from "@/lib/utils";

export function ErrorLayout({
  children,
  width = "wide",
  className,
  "data-testid": testId,
}: {
  children: React.ReactNode;
  /** wide = 560 px (404), narrow = 520 px (500). */
  width?: "wide" | "narrow";
  className?: string;
  "data-testid"?: string;
}) {
  return (
    <div
      data-rc-lock=""
      data-testid={testId}
      className={cn(
        "flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-8 py-6 [justify-content:safe_center] max-sm:px-4 max-sm:py-4",
        className,
      )}
    >
      <div
        className={cn(
          "flex w-full flex-col items-center text-center vh640:gap-3",
          width === "wide" ? "max-w-[560px] gap-5" : "max-w-[520px] gap-4.5",
        )}
      >
        {children}
      </div>
    </div>
  );
}

/** `.h1d`: Instrument Serif 2.75rem / 1.05. Focusable so the 500 page can move focus to it. */
export const ERROR_H1 = "m-0 font-serif text-[2.75rem] leading-[1.05] font-normal tracking-[-0.01em] text-cb-text focus:outline-none";
/** `.s5-p` */
export const ERROR_P = "m-0 text-[0.9375rem] leading-[1.55] text-cb-text-soft";
/** `.s5-cta` */
export const ERROR_ACTIONS = "flex flex-wrap items-center justify-center gap-2.5";
