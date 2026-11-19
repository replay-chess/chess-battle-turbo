/**
 * PositionRow (P8 plan S1, S6; `V3TryCatalogue` `.prow`, `V3LegendDetail` "Positions to play"). Universal (no hooks):
 * the static page renders it, and the `PositionsBrowser` island renders the same rows with selection.
 *
 * - `layout="board"` (S1 list): a 56 px board, "Kasparov vs Topalov", "Wijk aan Zee, 1999 · White to move", the first
 *   theme as a `Tag`. The island makes it a listbox option (`role="option"`, `id`, `aria-selected`, `onClick`: pass
 *   them as props); `selected` draws the board's `aria-current` look (fill + 2 px accent inset).
 * - `layout="compact"` (S6): the title ("Opera Game, move 10"), "White to move · 5+3" and an `action` slot (the
 *   row's Play `MemberCta`).
 * `disabled` dims the row (`aria-disabled`), e.g. offline rows.
 */
import type { PositionCard } from "@repo/contracts/http/catalog";
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";
import { sideName, tcLabel, themeLabel } from "./legend-format";
import { MiniBoardClient } from "./MiniBoardClient";

export type PositionRowData = Pick<
  PositionCard,
  "slug" | "white" | "black" | "event" | "year" | "fen" | "sideToMove" | "heroSide" | "themes" | "label" | "tc"
>;

export type PositionRowProps = {
  position: PositionRowData;
  layout?: "board" | "compact";
  /** Overrides "{white} vs {black}" (S6: "Opera Game, move 10"). */
  title?: string;
  selected?: boolean;
  disabled?: boolean;
  /** Right-hand slot (compact layout). */
  action?: React.ReactNode;
  className?: string;
} & Omit<React.ComponentProps<"div">, "title" | "children">;

/** "Wijk aan Zee, 1999 · White to move" (event and year only when known). */
export function positionSubLine(p: Pick<PositionCard, "event" | "year" | "sideToMove">): string {
  const where = [p.event, p.year != null ? String(p.year) : null].filter(Boolean).join(", ");
  return [where || null, `${sideName(p.sideToMove)} to move`].filter(Boolean).join(" · ");
}

export function PositionRow({
  position: p,
  layout = "board",
  title,
  selected = false,
  disabled = false,
  action,
  className,
  ...props
}: PositionRowProps) {
  const heading = title ?? `${p.white} vs ${p.black}`;
  if (layout === "compact") {
    return (
      <div
        className={cn("flex min-h-14 items-center gap-3 border-b border-cb-border px-3.5 py-1.5 last:border-b-0", disabled && "opacity-45", className)}
        aria-disabled={disabled || undefined}
        data-testid="position-row"
        data-slug={p.slug}
        {...props}
      >
        <span className="min-w-0 flex-1">
          <span className="block" data-rc-row-title="">{heading}</span>
          <span className="block text-ui text-cb-text-soft">
            {sideName(p.sideToMove)} to move · {tcLabel(p.tc)}
          </span>
        </span>
        {action}
      </div>
    );
  }
  const theme = p.themes[0];
  return (
    <div
      className={cn(
        "grid w-full cursor-pointer grid-cols-[56px_minmax(0,1fr)_auto] items-center gap-3.5 border-b border-cb-border px-3 py-1.5 text-left text-cb-text transition-colors hover:bg-cb-fill",
        selected && "bg-cb-fill shadow-[inset_2px_0_0_var(--cb-accent)]",
        disabled && "cursor-not-allowed opacity-45",
        className,
      )}
      aria-disabled={disabled || undefined}
      data-testid="position-row"
      data-slug={p.slug}
      data-selected={selected || undefined}
      {...props}
    >
      <MiniBoardClient fen={p.fen} orientation={p.heroSide} size={56} label={p.label} />
      <span className="flex min-w-0 flex-col leading-[1.35]">
        <span className="font-medium" data-rc-row-title="">{heading}</span>
        <span className="truncate text-ui text-cb-text-soft">{positionSubLine(p)}</span>
      </span>
      {theme ? <Tag>{themeLabel(theme)}</Tag> : <span />}
    </div>
  );
}
