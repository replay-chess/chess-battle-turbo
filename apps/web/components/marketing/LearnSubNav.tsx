/**
 * The Learn sub-nav (P8 plan D8-1, §4 "Shell modes"; the `.sub` row of V3LegendsCatalogue, V3LegendDetail,
 * V3OpeningsCatalogue, V3LearnLegends, V3LearnOpenings): 44 px tall links under `MarketingTopNav`, the current one
 * with a 2 px accent underline and `aria-current="page"`. On phones it becomes a horizontal scroll strip (the page
 * itself never scrolls sideways). Server component: the page passes `current`, so nothing reads the URL.
 */
import Link from "next/link";
import { cn } from "@/lib/utils";

export type LearnSection = "legends" | "openings" | "guide-legends" | "guide-openings";

export const LEARN_SECTIONS: readonly { key: LearnSection; href: string; label: string }[] = [
  { key: "legends", href: "/legends", label: "Legends" },
  { key: "openings", href: "/openings", label: "Openings" },
  { key: "guide-legends", href: "/learn/legends", label: "Guide: learning from legends" },
  { key: "guide-openings", href: "/learn/openings", label: "Guide: openings" },
];

export function LearnSubNav({
  current = null,
  label = "Learn",
  className,
}: {
  current?: LearnSection | null;
  /** Accessible name, default "Learn" (the gallery shows several and names them apart). */
  label?: string;
  className?: string;
}) {
  return (
    <nav
      aria-label={label}
      className={cn(
        "flex shrink-0 gap-1 overflow-x-auto border-b border-cb-border px-8 [scrollbar-width:none] narrow:px-5 tabbar:px-2 [&::-webkit-scrollbar]:hidden",
        className,
      )}
      data-testid="learn-subnav"
    >
      {LEARN_SECTIONS.map((s) => (
        <Link
          key={s.key}
          href={s.href}
          aria-current={current === s.key ? "page" : undefined}
          className="-mb-px inline-flex min-h-11 shrink-0 items-center border-b-2 border-transparent px-3 text-sm whitespace-nowrap text-cb-text-soft no-underline hover:text-cb-text aria-[current=page]:border-cb-accent aria-[current=page]:font-medium aria-[current=page]:text-cb-text"
          data-testid={`learn-subnav-${s.key}`}
        >
          {s.label}
        </Link>
      ))}
    </nav>
  );
}
