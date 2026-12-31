/**
 * LegendCard (P8 plan S5, `V3LegendsCatalogue` `.card`): portrait or initials (52 px), the serif name, "1837–1884 ·
 * Romantic · Attack" (`born 1963` for a living legend), and "12 positions · 5 lessons" (lessons hidden when 0). The
 * whole card links to `/legends/<slug>`. Universal (no hooks): the static page renders it and `LegendsBrowser`
 * filters the same cards on the client.
 */
import Link from "next/link";
import type { LegendCard as LegendCardData } from "@repo/contracts/http/catalog";
import { cn } from "@/lib/utils";
import { countsLine, legendMetaLine } from "./legend-format";
import { Portrait } from "./Portrait";

export type LegendCardProps = {
  legend: Pick<LegendCardData, "slug" | "name" | "initials" | "years" | "eraKey" | "style" | "portrait" | "positionsCount" | "lessonsCount">;
  className?: string;
} & Omit<React.ComponentProps<"a">, "href" | "children">;

export function LegendCard({ legend, className, ...props }: LegendCardProps) {
  return (
    <Link
      href={`/legends/${legend.slug}`}
      className={cn(
        "flex min-h-[168px] flex-col gap-2.5 border border-cb-border bg-cb-surface p-4 text-cb-text no-underline transition-colors hover:bg-cb-fill tabbar:min-h-[72px] tabbar:flex-row tabbar:items-center tabbar:gap-3.5 tabbar:p-3",
        className,
      )}
      data-testid="legend-card"
      data-slug={legend.slug}
      {...props}
    >
      <Portrait name={legend.name} initials={legend.initials} portrait={legend.portrait} size={52} className="tabbar:size-11!" />
      <span className="flex min-w-0 flex-1 flex-col gap-1 tabbar:gap-0.5">
        <span className="font-serif text-2xl/[1.1] tabbar:text-xl/[1.1]">{legend.name}</span>
        <span className="truncate font-mono text-xs text-cb-text-soft">{legendMetaLine(legend.years, legend.eraKey, legend.style)}</span>
        <span className="mt-auto pt-1.5 text-sm tabbar:pt-0">{countsLine(legend.positionsCount, legend.lessonsCount)}</span>
      </span>
    </Link>
  );
}
