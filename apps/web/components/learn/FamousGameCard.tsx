/**
 * FamousGameCard (P8 plan S6 "Famous games" = the legend's published lessons; `V3LegendDetail` `.row`): a 56 px
 * board at the lesson's start position, the title ("Opera Game"), the line under it ("Morphy vs Duke Karl & Count
 * Isouard · Paris 1858") and an arrow. The href is the visitor's: the lesson for members, sign-up or pricing with the
 * lesson as `redirect_url` otherwise (the page computes it with `ctaTarget()`); `prefetch={false}` (members-only
 * target). Universal, no hooks.
 */
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { MiniBoardClient } from "./MiniBoardClient";
import type { Side } from "./og/board-svg";

export type FamousGameCardProps = {
  href: string;
  title: string;
  sub: string;
  /** The lesson's start position. */
  fen: string;
  /** The side the lesson is told from (Paulsen vs Morphy is oriented for Black, plan S6 copy). */
  orientation?: Side;
  boardSize?: number;
  className?: string;
};

export function FamousGameCard({ href, title, sub, fen, orientation = "w", boardSize = 56, className }: FamousGameCardProps) {
  return (
    <Link
      href={href}
      prefetch={false}
      className={cn(
        "flex min-h-[76px] items-center gap-3.5 border-b border-cb-border px-3.5 py-1.5 text-cb-text no-underline transition-colors last:border-b-0 hover:bg-cb-fill",
        className,
      )}
      data-testid="famous-game-card"
    >
      <MiniBoardClient fen={fen} orientation={orientation} size={boardSize} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium">{title}</span>
        <span className="truncate text-ui text-cb-text-soft">{sub}</span>
      </span>
      <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
    </Link>
  );
}
