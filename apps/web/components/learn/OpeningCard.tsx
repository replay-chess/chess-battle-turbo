/**
 * OpeningCard (P8 plan S9, `V3OpeningsCatalogue` `.card`): a board of the line's final position (from CAT-3's
 * `placement`, no chess.js), the name with the ECO code as a `Tag`, and the first moves in mono ("1.e4 e5 2.Nf3 Nc6
 * 3.Bc4"), truncated. Links to `/openings/<slug>`. Universal: the static grid and the search island render the same
 * card. On phones (`tabbar`) it is a one-line row with a 56 px board.
 */
import Link from "next/link";
import type { OpeningCard as OpeningCardData } from "@repo/contracts/http/catalog";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";
import { MiniBoardClient } from "./MiniBoardClient";

export type OpeningCardProps = {
  opening: OpeningCardData;
  className?: string;
} & Omit<React.ComponentProps<"a">, "href" | "children">;

export function OpeningCard({ opening: o, className, ...props }: OpeningCardProps) {
  return (
    <Link
      href={`/openings/${o.slug}`}
      className={cn(
        "flex min-h-0 flex-col gap-2 border border-cb-border bg-cb-surface p-3 text-cb-text no-underline transition-colors hover:bg-cb-fill tabbar:flex-row tabbar:items-center tabbar:gap-3",
        className,
      )}
      data-testid="opening-card"
      data-slug={o.slug}
      {...props}
    >
      <span className="block w-[min(100%,22vh)] tabbar:w-14 tabbar:shrink-0">
        <MiniBoardClient fen={o.placement} orientation="w" size="fill" label={`${o.name} position`} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-start justify-between gap-1.5">
          <span className="text-body font-medium">{o.name}</span>
          <Tag className="shrink-0">{o.eco}</Tag>
        </span>
        <span className="truncate font-mono text-xs text-cb-text-soft">{o.line}</span>
      </span>
    </Link>
  );
}
