"use client";

// The legend result card's actions (phase-08 plan S3 "Result actions", S4; IC §0.16 `actions` slot): they replace P2's
// CTA row (P3's review primary stays above them).
//   - "Rematch · as Black" (colours swapped, "game n+1", no study) and "Restart" (same colour) → PLAY-1 through the
//     local controller (`LEGEND_BOT`, the parent's position; a double click reuses the request's Idempotency-Key);
//   - "Next Position" (the §8.3 cycle KT → BF → AK → TS → Opera Game → KT; a legend entry cycles that legend's
//     positions) → `/play/legend/<next>?entry=next`;
//   - "All Positions" (→ /legends/positions), or "Back to Morphy" (→ /legends/<legend>) when entered from a legend page;
//   - Share: copy the position page's link, download the PGN (P2's GET /api/games/[ref]/pgn).
// An aborted game shows Rematch and Restart only. Keys on the card: R = Rematch, N = Next (not while typing).

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { LegendBlock } from "@repo/contracts/http/games";
import { gamePgnHref } from "@/lib/api/queries/games";
import { BUTTONS, colorName } from "@/features/game/copy";
import { CreateGameError } from "@/features/game/screen/CreateGameError";
import { useController, useGame } from "@/features/game/screen/GameContext";
import { IconDownload, IconLink, IconReload, IconShare } from "@/features/game/screen/icons";

/** Where "Next Position" goes. */
export function nextHref(next: NonNullable<LegendBlock["next"]>): string {
  return `/play/legend/${next.slug}?entry=next`;
}

/** "Back to Morphy" for a legend-page entry, else "All Positions". */
export function backLink(legend: Pick<LegendBlock, "entry" | "legend">): { href: string; label: string } {
  if (legend.entry === "legend" && legend.legend) return { href: `/legends/${legend.legend.slug}`, label: `Back to ${legend.legend.short}` };
  return { href: "/legends/positions", label: "All Positions" };
}

export const REMATCH_TOAST = (side: "w" | "b") => `Rematch: colours swapped. You play ${colorName(side)}.`;

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");

export function LegendResultActions({ legend }: { legend: LegendBlock }) {
  const controller = useController();
  const router = useRouter();
  const ref = useGame((g) => g.state.ref);
  const me = useGame((g) => g.state.you.color ?? "w");
  const aborted = useGame((g) => g.state.result?.method === "aborted");
  const creating = useGame((g) => g.bot?.creating ?? null);
  const [share, setShare] = useState(false);
  const [copied, setCopied] = useState(false);
  const swapped = me === "w" ? "b" : "w";
  const back = backLink(legend);
  const next = legend.next;

  const rematch = () => {
    if (creating) return;
    toast(REMATCH_TOAST(swapped), { id: `legend-rematch:${ref}` });
    controller.offerRematch();
  };
  const restart = () => {
    if (creating) return;
    controller.restart?.();
  };
  const goNext = () => {
    if (next) router.push(nextHref(next));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        rematch();
      } else if ((e.key === "n" || e.key === "N") && next && !aborted) {
        e.preventDefault();
        goNext();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/legends/positions/${legend.slug}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked */
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }} data-testid="legend-result-actions">
      <div className="g-cta__row">
        {/* The controller's create in flight (fix-b, staging m13): cleared again when it fails (a local flag stayed set). */}
        <button type="button" className="g-act" onClick={rematch} disabled={creating !== null} aria-busy={creating === "rematch" || undefined} data-testid="legend-rematch">
          {creating === "rematch" ? BUTTONS.starting : BUTTONS.rematchBot(swapped)}
        </button>
        <button type="button" className="g-act" onClick={restart} disabled={creating !== null} aria-busy={creating === "restart" || undefined} data-testid="legend-restart-over">
          <IconReload size={14} />
          {creating === "restart" ? BUTTONS.starting : BUTTONS.restart}
        </button>
      </div>
      <CreateGameError />
      {aborted ? null : (
        <div className="g-cta__row">
          {next ? (
            <Link className="g-act" href={nextHref(next)} prefetch={false} data-testid="legend-next" aria-label={`Next position: ${next.title}`}>
              Next Position
            </Link>
          ) : null}
          <Link className="g-act" href={back.href} prefetch={false} data-testid="legend-back">
            {back.label}
          </Link>
          <button
            type="button"
            className="g-act g-sq44"
            onClick={() => setShare((v) => !v)}
            aria-expanded={share}
            aria-label={BUTTONS.share}
            data-testid="legend-share"
          >
            <IconShare />
          </button>
        </div>
      )}
      {share && !aborted ? (
        <div role="group" aria-label="Share" className="g-share">
          <button type="button" className="g-act" onClick={copyLink}>
            <IconLink size={14} />
            {copied ? BUTTONS.linkCopied : BUTTONS.copyLink}
          </button>
          <a className="g-act" href={gamePgnHref(ref)} download data-testid="download-pgn">
            <IconDownload size={14} />
            {BUTTONS.downloadPgn}
          </a>
        </div>
      ) : null}
    </div>
  );
}
