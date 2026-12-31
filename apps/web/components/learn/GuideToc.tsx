"use client";

/**
 * GuideToc (P8 plan S11, `V3LearnOpenings` "In this guide"): the table of contents of a Learn guide. On desktop and
 * iPad landscape it is the board's card of numbered rows (the current part tinted); on phones and iPad portrait it is
 * a button, "In This Guide", that opens the same rows in a `Sheet`. The rows are in-page anchors (`#why`, `#drill`,
 * `#principles`, `#leave-theory`): the parts render as sections of the same panel, so a row scrolls the panel there.
 */
import { ListOrdered } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { trackLearn } from "./openings-telemetry";

export type GuidePart = { n: number; anchor: string; label: string };

export type GuideKind = "legends" | "openings";
export type GuideCtaTarget = "play" | "lesson" | "drill" | "catalogue" | "pricing" | "signup";

export type GuideTocProps = {
  parts: readonly GuidePart[];
  /** The guide this TOC belongs to: `guide_viewed` is sent once when it mounts. */
  guide?: GuideKind;
  /** The part the reader is on (tinted, `aria-current`). */
  current?: number;
  className?: string;
};

function Rows({ parts, current, onPick }: { parts: readonly GuidePart[]; current?: number; onPick?: () => void }) {
  return (
    <ol className="m-0 list-none p-0">
      {parts.map((p) => (
        <li key={p.n}>
          <a
            href={`#${p.anchor}`}
            onClick={onPick}
            aria-current={p.n === current ? "location" : undefined}
            className={cn(
              "flex min-h-12 items-center gap-3 border-b border-cb-border px-3.5 text-cb-text no-underline last:border-b-0 hover:bg-cb-fill",
              p.n === current && "bg-cb-fill font-medium",
            )}
            data-testid={`guide-toc-${p.anchor}`}
          >
            <span className="w-5 font-mono text-cb-text-soft" aria-hidden="true">
              {p.n}
            </span>
            <span className="flex-1">
              <span className="sr-only">Part {p.n}: </span>
              {p.label}
            </span>
          </a>
        </li>
      ))}
    </ol>
  );
}

export function GuideToc({ parts, guide, current, className }: GuideTocProps) {
  const [open, setOpen] = useState(false);
  const viewed = useRef(false);
  useEffect(() => {
    if (!guide || viewed.current) return;
    viewed.current = true;
    trackLearn("guide_viewed", { guide });
  }, [guide]);
  return (
    <div className={className} data-testid="guide-toc">
      <nav aria-label="In this guide" className="border border-cb-border bg-cb-surface tabbar:hidden">
        <h2 className="m-0 px-3.5 pt-2.5 pb-1 font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">In this guide</h2>
        <Rows parts={parts} current={current} />
      </nav>
      <div className="hidden tabbar:block">
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button variant="secondary" size="md" iconStart={<ListOrdered />} block data-testid="guide-toc-open">
              In This Guide
            </Button>
          </SheetTrigger>
          <SheetContent title="In This Guide" bodyClassName="px-0">
            <nav aria-label="In this guide">
              <Rows parts={parts} current={current} onPick={() => setOpen(false)} />
            </nav>
          </SheetContent>
        </Sheet>
      </div>
    </div>
  );
}

/** A guide's call to action as a plain link, with `guide_cta_clicked {guide, target}`. */
export function GuideCtaLink({
  guide,
  target,
  href,
  className,
  children,
  "data-testid": testId,
}: {
  guide: GuideKind;
  target: GuideCtaTarget;
  href: string;
  className?: string;
  children: React.ReactNode;
  "data-testid"?: string;
}) {
  return (
    <Link href={href} className={className} onClick={() => trackLearn("guide_cta_clicked", { guide, target })} data-testid={testId}>
      {children}
    </Link>
  );
}
