"use client";

// The legend game's panel header and phone top-bar title (phase-08 plan S3 layout; boards V3TryGame*: "Kasparov vs
// Topalov · Wijk aan Zee 1999" + "5+3 · vs Engine · game 2"; phones "5+3 · practice · game 2"). The left part is the
// game's own header (`meta.header`, written at creation); the series number comes from `snapshot.legend`. Before the
// first move the coach line introduces the position (authored copy: never VERIFIED, P2 H-04).

import type { LegendBlock } from "@repo/contracts/http/games";
import { ShellBackOverride, ShellCurrentOverride } from "@/components/shell/back-override";
import { useGame } from "@/features/game/screen/GameContext";

/** The phone Back target (S3): the legend page for a legend-page entry, else the position page. */
export function legendBack(legend: Pick<LegendBlock, "entry" | "legend" | "slug">): { href: string; label: string } {
  if (legend.entry === "legend" && legend.legend) return { href: `/legends/${legend.legend.slug}`, label: legend.legend.short };
  return { href: `/legends/positions/${legend.slug}`, label: "Position" };
}

/** "5+3 · vs Engine · game 2" (D/IL) or "5+3 · practice · game 2" (phones). */
export function legendHeaderRight(tcLabel: string | null, seriesNo: number, kind: "side" | "bar"): string {
  return [tcLabel ?? "Untimed", kind === "side" ? "vs Engine" : "practice", `game ${seriesNo}`].join(" · ");
}

/** "You play Kasparov from here. Clocks start once both sides have moved; Rematch swaps colours." */
export function legendCoachLine(legend: Pick<LegendBlock, "heroName">, heroToMove: boolean): string {
  return heroToMove
    ? `You play ${legend.heroName} from here. Clocks start once both sides have moved; Rematch swaps colours.`
    : `You play against ${legend.heroName} this time: the engine plays ${legend.heroName}'s side and moves first. Rematch swaps colours.`;
}

export function LegendGameHeader({ legend }: { legend: LegendBlock }) {
  const left = useGame((g) => g.state.header.left);
  const tc = useGame((g) => g.state.tc?.label ?? null);
  const fresh = useGame((g) => g.state.moves.trim() === "" && g.state.phase === "playing");
  const heroToMove = useGame((g) => {
    const me = g.state.you.color;
    const startSide = g.state.startFen.trim().split(/\s+/)[1] === "b" ? "b" : "w";
    return me === startSide;
  });
  const back = legendBack(legend);
  return (
    <>
      <ShellBackOverride target={{ key: "legends", href: back.href, label: back.label }} />
      {legend.entry === "legend" ? <ShellCurrentOverride destination="legends" /> : null}
      {/* The legend title wraps rather than being cut (P2's head truncates its first label). The head wraps too: a long
          title takes the full panel width over "5+3 · vs engine · game 1" instead of four lines beside it (FIX-2, R2-5). */}
      <div className="g-head" style={{ flexWrap: "wrap", rowGap: 2 }} data-g-side="" data-testid="legend-game-header">
        <span className="g-lbl" style={{ whiteSpace: "normal" }} data-testid="game-header-left">
          {left}
        </span>
        <span className="g-lbl" data-testid="game-header-right">
          {legendHeaderRight(tc, legend.seriesNo, "side")}
        </span>
      </div>
      {fresh ? (
        <div className="g-zone" data-variant="soft" data-testid="legend-coach-line">
          <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
            <span
              className="g-mono"
              aria-hidden="true"
              style={{ width: 24, height: 24, flex: "none", border: "1px solid var(--cb-border-strong)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "0.6875rem" }}
            >
              C
            </span>
            <span className="g-body">{legendCoachLine(legend, heroToMove)}</span>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** Longest game name the phone top bar shows on one line (14 px: ~180 px at 360 between Back and the actions). */
export const TOPBAR_NAME_MAX = 20;

/**
 * The phone top bar's two single lines (fix-r5 F12; staging 2026-12-16 m7b: "Morphy vs Brunswick & Isouard" wrapped to
 * two lines plus the subline at 360 and spilled past the 44 px bar): a short game name stays whole ("Kasparov vs
 * Topalov" / "5+3 · practice · game 2"); a long one puts the legend's short name on the first line and the opponent in
 * the subline ("Morphy" / "vs Brunswick & Isouard · 5+3 · game 2"), never a name cut mid-word. `full` is the whole text.
 */
export function legendTopBarLines(
  name: string | null,
  legend: Pick<LegendBlock, "heroName" | "opponentName" | "seriesNo">,
  tcLabel: string | null,
  backLabel: string | null = null,
): { title: string; sub: string; full: string } {
  const whole = name ?? `${legend.heroName} vs ${legend.opponentName}`;
  const right = legendHeaderRight(tcLabel, legend.seriesNo, "bar");
  const full = `${whole} · ${right}`;
  if (whole.length <= TOPBAR_NAME_MAX) return { title: whole, sub: right, full };
  // fix-r8 (A9, staging 59201199: "Morphy" twice at 360, in the back link and the title): when the back link already
  // names the legend (entered from the legend's page), the title is the opponent, so the bar reads "‹ Morphy | vs …".
  if (backLabel === legend.heroName) return { title: `vs ${legend.opponentName}`, sub: right, full };
  return { title: legend.heroName, sub: [`vs ${legend.opponentName}`, tcLabel ?? "Untimed", `game ${legend.seriesNo}`].join(" · "), full };
}

/** Phones and iPad portrait: "Kasparov vs Topalov" over "5+3 · practice · game 2" in the shell's top bar. */
export function LegendTopBarTitle({ legend }: { legend: LegendBlock }) {
  const tc = useGame((g) => g.state.tc?.label ?? null);
  const name = useGame((g) => g.state.position?.name ?? null);
  const lines = legendTopBarLines(name, legend, tc, legendBack(legend).label);
  const one = { overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis", minWidth: 0 } as const;
  return (
    <span style={{ display: "flex", flexDirection: "column", lineHeight: 1.15, minWidth: 0 }} title={lines.full} data-testid="legend-topbar-title">
      <span style={{ fontWeight: 500, fontSize: "0.875rem", lineHeight: 1.15, ...one }} data-testid="legend-topbar-name">
        {lines.title}
      </span>
      <span className="g-lbl" style={one} data-testid="game-topbar-title">
        {lines.sub}
      </span>
    </span>
  );
}
