"use client";

/**
 * PositionPreview (phase-08 plan S2, `V3TryPosition` / `V3iPhoneTryPosition` / `V3iPadTryPosition`): the legend
 * position detail's one-viewport stage. The board (P4's `StaticBoard`, no chess.js) between two preview player bars
 * — "E · Engine · as Topalov · Black · 5:00" over "You · as Kasparov · White · 5:00", no clock running — and the aside
 * the page renders on the server (`info`), followed by the CTA block: the visitor's `MemberCta` (members: "Play vs
 * Bot", or "Play This Position" when the hero is a living legend, D8-18), "About This Game" (the hero legend's page;
 * hidden without one) and the hint line. In stack mode (phones, iPad portrait) the CTA moves to the pinned bar.
 *
 * Keys: `F` flips the board (the bars swap with it); Enter on the page (nothing focused) focuses the CTA. The engine
 * files are prefetched for members on CTA intent or after 3 s idle (`EnginePrefetch`). Telemetry:
 * `legend_position_selected {source: "detail"}` once, `legend_cta_clicked` / `learn_paywall_hit` on the CTA.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import type { PositionCard } from "@repo/contracts/http/catalog";
import { BoardStage } from "@/components/layout/BoardStage";
import { ScrollRegion } from "@/components/layout/ScrollRegion";
import { StaticBoard } from "@/components/board/StaticBoard";
import { Button } from "@/components/ui/button";
import { EnginePrefetch } from "./EnginePrefetch";
import { sideName } from "./legend-format";
import { trackCtaClick, trackLearn } from "./learn-telemetry";
import { MemberCta } from "./MemberCta";
import { useClientHint } from "./useVisitor";
import { memberPlayLabel, previewBars, previewClock, youPlayLine, type PreviewBar } from "./positions-view";

export { memberPlayLabel, previewBars, previewClock, youPlayLine, type PreviewBar };

type Side = "w" | "b";


// ── the island ───────────────────────────────────────────────────────────────────────────────────────────────────

export type PositionPreviewProps = {
  position: PositionCard;
  /** The hero side's legend: About This Game, and the living-legend copy. */
  hero: { slug: string; name: string; living: boolean } | null;
  /** The aside's text block (eyebrow, h1, tags, blurb), rendered by the page on the server. */
  info: React.ReactNode;
};

function Bar({ bar, initials }: { bar: PreviewBar; initials: string }) {
  const engine = bar.who === "engine";
  return (
    <div className="flex w-full items-center gap-2.5" data-testid={`preview-bar-${bar.who}`}>
      <span
        aria-hidden="true"
        className={
          engine
            ? "inline-flex size-[30px] shrink-0 items-center justify-center rounded-full bg-cb-accent font-mono text-label text-cb-accent-fg"
            : "inline-flex size-[30px] shrink-0 items-center justify-center rounded-full border border-cb-border-strong bg-cb-fill font-mono text-label text-cb-text-soft"
        }
      >
        {engine ? "E" : initials}
      </span>
      <span className="min-w-0 flex-1 truncate">
        {engine ? "Engine" : "You"}{" "}
        <span className="font-mono text-xs text-cb-text-soft">
          as {bar.as} · {sideName(bar.side)}
        </span>
      </span>
      <span className="border border-cb-border-strong px-2.5 py-0.5 font-mono text-lg font-medium tabbar:text-base" aria-label={`Clock ${bar.clock}`}>
        {bar.clock}
      </span>
    </div>
  );
}

export function PositionPreview({ position: p, hero, info }: PositionPreviewProps) {
  const [orientation, setOrientation] = useState<Side>(p.heroSide);
  const hint = useClientHint();
  const initials = hint.signedIn && hint.initials ? hint.initials.slice(0, 2) : "Y";
  const bars = previewBars(p, orientation);
  const playHref = `/play/legend/${p.slug}?entry=detail`;
  const label = memberPlayLabel(hero?.living ?? false);

  useEffect(() => {
    trackLearn("legend_position_selected", { slug: p.slug, source: "detail" });
  }, [p.slug]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (e.key === "f" || e.key === "F") setOrientation((o) => (o === "w" ? "b" : "w"));
      else if (e.key === "Enter" && (t === document.body || t === null || t?.id === "main")) {
        e.preventDefault();
        document.querySelector<HTMLElement>('[data-testid="position-cta"]')?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const cta = (bar: boolean) => (
    <EnginePrefetch>
      <MemberCta
        memberHref={playHref}
        memberLabel={label}
        block
        className="min-h-[50px] text-[0.9375rem]"
        onNavigate={(kind) => trackCtaClick("detail", "play", p.slug, kind)}
        data-testid={bar ? "position-bar-cta" : "position-cta"}
      />
    </EnginePrefetch>
  );

  return (
    <BoardStage
      label="Position"
      asideWidth="trainer"
      top={<Bar bar={bars.top} initials={initials} />}
      bottom={<Bar bar={bars.bottom} initials={initials} />}
      board={<StaticBoard fen={p.fen} orientation={orientation} label={p.label} data-testid="position-board" />}
      aside={
        <ScrollRegion label="About this position" className="flex h-full flex-col justify-between gap-5 border border-cb-border bg-cb-surface p-5.5 tabbar:border-0 tabbar:bg-transparent tabbar:px-4 tabbar:py-2">
          <div className="flex flex-col gap-3.5">{info}</div>
          <div className="flex flex-col gap-2" data-testid="position-actions">
            <div className="flex flex-col gap-2" data-rc-side-only="">
              {cta(false)}
            </div>
            {hero ? (
              <Button asChild variant="secondary" block>
                <Link href={`/legends/${hero.slug}`} data-testid="position-about">
                  About This Game
                </Link>
              </Button>
            ) : null}
            <p className="m-0 text-center text-xs text-cb-text-soft" data-rc-side-only="">
              Saved to your games and reviewed by the coach.
            </p>
          </div>
        </ScrollRegion>
      }
      footer={
        <div className="flex w-full items-center border-t border-cb-border bg-cb-bg px-4 py-1" data-testid="position-cta-bar">
          {cta(true)}
        </div>
      }
    />
  );
}
