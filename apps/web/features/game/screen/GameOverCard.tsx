"use client";

// The result card (plan 4.3 "Result card fields", 2.4): kind label, title, method line, then the named slots in
// their fixed order (rating P9, tournament P12, accuracy P3, bank P5, coach P3/P7, legend P3), the CTA row and
// Share (Copy link, Download PGN; no image until P3's shares). It replaces the top of the panel (desktop) or renders
// in the zone under the board (phones); it never covers the board. Later phases add a slot, never edit the card.
// P9 (phase-09 plan 4.9) lights up the rating line under the method ("Blitz 1184 → 1192 (+8)", from
// `game:result.ratings`; mono 0.75rem in the title column as on the V3Game board) and, with `play-hub-v3` on, the
// New Game target (newGameHref in copy.ts).
// P12 (phase-12 plan §4.7, `tournaments-v3`): an arena game fills the `tournament` slot with GameOverTournamentLine and
// swaps the CTA row's Back to Tournament for Find Match / Back to Arena / See Results (GameOverTournamentCtas). No
// rematch in tournament games (canRematch already excludes them); the coach and bank slots are untouched.

import { lazy, Suspense, useState } from "react";
import Link from "next/link";
import { ReviewPrimaryLazy } from "@/features/review/game-over/lazy";
import { trackGame } from "@/lib/analytics/game-events";
import { useFlag } from "@/lib/flags/client";
import { gamePgnHref } from "@/lib/api/queries/games";
import { BUTTONS, copyCtx, newGameHref, ratingChangeLine, resultCopy } from "../copy";
import { useRatingResult } from "../live/ratingResults";
import { useController, useGame, useView } from "./GameContext";
import { GameOverTournamentCtas, GameOverTournamentLine } from "./GameOverTournamentLine";
import { useArenaInfo } from "./zones/TournamentStrip";
import { IconArrow, IconDownload, IconLink, IconReload, IconShare } from "./icons";

// "Watch another game" opens for spectators of an ended game only: its dialog and the live-list query load on the
// first open, not with every game page (/game/[ref] First Load JS is held to 600 kB gz by check-bundle-budgets.mjs).
const LiveGamesSheet = lazy(() => import("./LiveGamesSheet").then((m) => ({ default: m.LiveGamesSheet })));

// P8 (phase-08 S3, IC §0.16): `legendTeaser` (the legend practice "Coach review" teaser, before P3's `legend` block)
// and `actions` (a legend game's own action row: it replaces the card's CTA row and share group; the review primary
// stays).
export type ResultSlot = "rating" | "tournament" | "accuracy" | "bank" | "coach" | "legendTeaser" | "legend" | "actions";
export type ResultSlots = Partial<Record<ResultSlot, React.ReactNode>>;
const SLOT_ORDER: readonly ResultSlot[] = ["rating", "tournament", "accuracy", "bank", "coach", "legendTeaser", "legend"];

export function GameOverCard({ slots = {}, inSheet = false }: { slots?: ResultSlots; inSheet?: boolean }) {
  const headingId = inSheet ? "g-result-h-sheet" : "g-result-h";
  const controller = useController();
  const view = useView();
  const state = useGame((g) => g.state);
  const [share, setShare] = useState(false);
  const [copied, setCopied] = useState(false);
  const [watchOpen, setWatchOpen] = useState(false);
  // Mounted from the first open on, so later opens and every close keep the dialog's own transitions.
  const [watchMounted, setWatchMounted] = useState(false);
  const reviewV3 = useFlag("review-v3"); // P3-D29: the review primary (lazy) replaces the /analysis link
  const playHubV3 = useFlag("play-hub-v3");
  const mine = state.you.role === "player" && state.you.color ? state.you.color : null;
  const rating = useRatingResult(state.ref, mine);
  const arena = useArenaInfo() !== null; // P12: a v3 arena game, viewed by one of its players
  const r = view.result;
  if (!r) return null;

  const ctx = copyCtx(state);
  const text = resultCopy(r, ctx, state);
  const player = !ctx.spectator;
  const aborted = r.method === "aborted";
  const bot = state.mode === "BOT";
  const tournament = state.mode === "TOURNAMENT";
  const oppOnline = state.players[ctx.me === "w" ? "b" : "w"].online;
  const canRematch = player && !aborted && !bot && (state.mode === "FRIEND" || state.mode === "ONLINE") && !state.rematch;
  const newHref = newGameHref(state, playHubV3);

  const copyLink = async () => {
    trackGame("share_game", { method: "link" });
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/game/${state.ref}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked */
    }
  };

  return (
    <div className="g-zone" style={{ gap: 12 }} data-testid={inSheet ? "zone-result-sheet" : "zone-result"}>
      <div className="g-result" data-kind={r.kind} data-arena={arena ? "" : undefined} role="region" aria-labelledby={headingId} data-testid={inSheet ? "game-result-sheet" : "game-result"}>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <span className="g-lbl">{text.kindLabel}</span>
          <h2 id={headingId} className="g-serif" data-testid="game-result-title">
            {text.title}
          </h2>
          <span style={{ fontSize: "0.9375rem" }} className="g-soft" data-testid="game-result-method">
            {text.method}
          </span>
          {rating && !aborted ? (
            <span className="g-mono" style={{ fontSize: "0.75rem" }} data-testid="game-result-rating" data-delta={rating.delta}>
              {ratingChangeLine(rating)}
            </span>
          ) : null}
        </div>
        {SLOT_ORDER.map((k) => {
          const slot = k === "tournament" && arena && !slots.tournament ? <GameOverTournamentLine /> : slots[k];
          return slot ? <div key={k} data-slot={k}>{slot}</div> : null;
        })}
        <div className="g-cta">
          {player && !aborted && reviewV3 ? <ReviewPrimaryLazy /> : null}
          {player && !aborted && !reviewV3 ? (
            <Link className="g-btn-p" href={`/analysis/${state.ref}`} style={{ minHeight: 48 }} prefetch={false} onClick={() => trackGame("game_over_cta", { cta: "analyse" })} data-testid="analyse-game">
              {BUTTONS.analyse}
              <IconArrow />
            </Link>
          ) : null}
          {slots.actions ? <div data-slot="actions">{slots.actions}</div> : null}
          {slots.actions ? null : (
            <div className="g-cta__row">
              {aborted && !tournament ? (
                <Link className="g-btn-p" href={newHref} onClick={() => trackGame("game_over_cta", { cta: "new_game" })} data-testid="aborted-new-game">
                  {r.abortedBy === "no_show" ? BUTTONS.findAnotherOpponent : BUTTONS.newGame}
                </Link>
              ) : null}
              {ctx.spectator ? (
                <button type="button" className="g-btn-p" onClick={() => {
                    trackGame("game_over_cta", { cta: "watch_another" });
                    setWatchMounted(true);
                    setWatchOpen(true);
                  }}
                  data-testid="watch-another"
                >
                  {BUTTONS.watchAnother}
                </button>
              ) : null}
              {canRematch ? (
                <button
                  type="button"
                  className="g-act"
                  onClick={() => {
                    trackGame("game_over_cta", { cta: "rematch" });
                    controller.offerRematch();
                  }}
                  disabled={!oppOnline}
                  data-testid="rematch-button"
                >
                  <IconReload size={14} />
                  {BUTTONS.rematch}
                </button>
              ) : null}
              {bot && player ? (
                <>
                  <button type="button" className="g-act" onClick={() => {
                      trackGame("game_over_cta", { cta: "rematch" });
                      controller.offerRematch();
                    }}
                    data-testid="bot-rematch"
                  >
                    {BUTTONS.rematchBot(ctx.me === "w" ? "b" : "w")}
                  </button>
                  {controller.restart ? (
                    <button type="button" className="g-act" onClick={() => {
                        trackGame("game_over_cta", { cta: "restart" });
                        controller.restart?.();
                      }}
                      data-testid="bot-restart"
                    >
                      {BUTTONS.restart}
                    </button>
                  ) : null}
                </>
              ) : null}
              {arena ? (
                <GameOverTournamentCtas newHref={newHref} />
              ) : tournament ? (
                <Link className="g-act" href="/tournaments" onClick={() => trackGame("game_over_cta", { cta: "back_to_tournament" })}>
                  {BUTTONS.backToTournament}
                </Link>
              ) : !aborted ? (
                <Link className="g-act" href={newHref} onClick={() => trackGame("game_over_cta", { cta: "new_game" })} data-testid="new-game">
                  {BUTTONS.newGame}
                </Link>
              ) : null}
              <button
                type="button"
                className="g-act g-sq44"
                onClick={() => setShare((v) => !v)}
                aria-expanded={share}
                aria-label={BUTTONS.share}
                data-testid="share-button"
              >
                <IconShare />
              </button>
            </div>
          )}
          {share && !slots.actions ? (
            <div role="group" aria-label="Share" className="g-share">
              <button type="button" className="g-act" onClick={copyLink}>
                <IconLink size={14} />
                {copied ? BUTTONS.linkCopied : BUTTONS.copyLink}
              </button>
              {player && !aborted ? (
                <a
                  className="g-act"
                  href={gamePgnHref(state.ref)}
                  download
                  onClick={() => trackGame("share_game", { method: "pgn" })}
                  data-testid="download-pgn"
                >
                  <IconDownload size={14} />
                  {BUTTONS.downloadPgn}
                </a>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
      {ctx.spectator && watchMounted ? (
        <Suspense fallback={null}>
          <LiveGamesSheet open={watchOpen} onOpenChange={setWatchOpen} />
        </Suspense>
      ) : null}
    </div>
  );
}
