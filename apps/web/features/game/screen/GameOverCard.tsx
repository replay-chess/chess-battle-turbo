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

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ReviewPrimaryLazy } from "@/features/review/game-over/lazy";
import { trackGame } from "@/lib/analytics/game-events";
import { useFlag } from "@/lib/flags/client";
import { gamePgnHref } from "@/lib/api/queries/games";
import { BUTTONS, copyCtx, isStaleFriendCancel, newGameHref, ratingChangeLine, REMATCH_CLOSED, resultCopy, withLegendNames } from "../copy";
import { usePlaysAs } from "./playsAsContext";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { useRatingResult } from "../live/ratingResults";
import { CreateGameError } from "./CreateGameError";
import { useController, useGame, useView } from "./GameContext";
import { GameOverTournamentCtas, GameOverTournamentLine } from "./GameOverTournamentLine";
import { useArenaInfo } from "./zones/TournamentStrip";
import type { GameState } from "@repo/game-core/machine/types";
import { rematchWindowEndsAt } from "../rechallenge";
import { useSteadyFlag } from "./useSteadyFlag";
import { IconArrow, IconDownload, IconLink, IconNext, IconReload, IconShare } from "./icons";

// "Watch another game" opens for spectators of an ended game only: its dialog and the live-list query load on the
// first open, not with every game page (/game/[ref] First Load JS is held to 600 kB gz by check-bundle-budgets.mjs).
const LiveGamesSheet = lazy(() => import("./LiveGamesSheet").then((m) => ({ default: m.LiveGamesSheet })));
// fix-r6: the challenge client loads only when the card offers a new challenge (past the rematch window).
const NewChallengeButton = lazy(() => import("./NewChallengeButton").then((m) => ({ default: m.NewChallengeButton })));

/**
 * fix-r6 (run 8 "Rated play"): true while a rematch may still be offered (REMATCH_WINDOW_MS after the end on the
 * server's clock); re-renders once when the window closes, so the card switches to "New Challenge with <name>".
 */
export function useRematchWindowOpen(state: Pick<GameState, "phase" | "result">, serverNow: () => number): boolean {
  const endsAt = rematchWindowEndsAt(state);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (endsAt === null) return;
    const left = endsAt - serverNow();
    if (left <= 0) return;
    const id = setTimeout(() => setTick((n) => n + 1), left + 20);
    return () => clearTimeout(id);
  }, [endsAt, serverNow]);
  return endsAt !== null && serverNow() < endsAt;
}

// P8 (phase-08 S3, IC §0.16): `legendTeaser` (the legend practice "Coach review" teaser, before P3's `legend` block)
// and `actions` (a legend game's own action row: it replaces the card's CTA row and share group; the review primary
// stays).
export type ResultSlot = "rating" | "tournament" | "accuracy" | "bank" | "coach" | "legendTeaser" | "legend" | "actions";
export type ResultSlots = Partial<Record<ResultSlot, React.ReactNode>>;
const SLOT_ORDER: readonly ResultSlot[] = ["rating", "tournament", "accuracy", "bank", "coach", "legendTeaser", "legend"];

/** The nearest scroller of the card: the zone itself (side mode), the stage aside (phones) or a sheet's body. */
function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1) return n;
    if (n.matches("[data-rc-aside]")) return null;
  }
  return null;
}

/**
 * "More below" (staging 2026-12-04, F4): the card's CTA block is pinned to the bottom of its scroller (game.css), so
 * its slots (rating, coach line, a legend's comparison) can sit under it, out of sight. The cue says so and scrolls.
 * True while part of the CARD (not the move strip after it) is below the scroller's bottom edge.
 */
function useMoreBelow(ref: React.RefObject<HTMLElement | null>): [boolean, () => void] {
  const [more, setMore] = useState(false);
  const scroller = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const zone = ref.current;
    if (!zone) return;
    let sc: HTMLElement | null = null;
    const check = () => {
      const next = scrollerOf(zone);
      if (next !== sc) {
        sc?.removeEventListener("scroll", check);
        next?.addEventListener("scroll", check, { passive: true });
        sc = next;
        scroller.current = next;
      }
      if (!sc) return setMore(false);
      const hidden = sc === zone ? sc.scrollHeight - sc.clientHeight - sc.scrollTop : zone.getBoundingClientRect().bottom - sc.getBoundingClientRect().bottom;
      setMore(hidden > 8);
    };
    check();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null;
    ro?.observe(zone);
    const aside = zone.closest("[data-rc-aside]");
    if (aside) ro?.observe(aside);
    return () => {
      sc?.removeEventListener("scroll", check);
      ro?.disconnect();
    };
  }, [ref]);
  const scroll = () => {
    const sc = scroller.current;
    if (!sc) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    sc.scrollBy({ top: Math.max(48, sc.clientHeight * 0.6), behavior: reduce ? "auto" : "smooth" });
  };
  return [more, scroll];
}

export function GameOverCard({ slots = {}, inSheet = false }: { slots?: ResultSlots; inSheet?: boolean }) {
  const zoneRef = useRef<HTMLDivElement>(null);
  const [moreBelow, scrollMore] = useMoreBelow(zoneRef);
  const headingId = inSheet ? "g-result-h-sheet" : "g-result-h";
  const controller = useController();
  const view = useView();
  const state = useGame((g) => g.state);
  // A bot Rematch / Restart in flight (fix-b, staging m13): both buttons wait, the pressed one says so.
  const creating = useGame((g) => g.bot?.creating ?? null);
  const rematchClosed = useGame((g) => g.rematchClosed ?? false);
  const [share, setShare] = useState(false);
  const [copied, setCopied] = useState(false);
  const [watchOpen, setWatchOpen] = useState(false);
  // Mounted from the first open on, so later opens and every close keep the dialog's own transitions.
  const [watchMounted, setWatchMounted] = useState(false);
  const reviewV3 = useFlag("review-v3"); // P3-D29: the review primary (lazy) replaces the /analysis link
  const playHubV3 = useFlag("play-hub-v3");
  const mine = state.you.role === "player" && state.you.color ? state.you.color : null;
  const rating = useRatingResult(state.ref, mine);
  // fix-r5 F2 (staging 2026-12-16, 600 × 440: in the two-column layout only "DEFEAT" showed and no sheet opened): on a
  // short side-mode stage (game.css shows .g-sheetprobe only there) the game's end opens the card in the Result sheet
  // by itself, once, as GameActionBar does for the folded stack layout; the panel's own copy stays for later.
  const windowOpen = useRematchWindowOpen(state, controller.serverNow);
  const probe = useRef<HTMLSpanElement>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const autoOpened = useRef(false);
  const over = view.result !== null;
  useEffect(() => {
    if (inSheet || !over) return;
    const check = () => {
      const el = probe.current;
      if (autoOpened.current || !el || getComputedStyle(el).display === "none") return;
      autoOpened.current = true;
      setSheetOpen(true);
    };
    check();
    // A stage made short after the end (a rotation, a resized window) opens it then, still once: the stage's own size
    // decides (its container queries), so it is observed, and read on the next frame once the queries applied.
    const stage = probe.current?.closest(".rc-stage");
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(check);
    };
    const ro = stage && typeof ResizeObserver !== "undefined" ? new ResizeObserver(later) : null;
    if (stage) ro?.observe(stage);
    return () => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
    };
  }, [inSheet, over]);
  const steadyOppOnline = useSteadyFlag(state.players[mine === "w" ? "b" : "w"].online);
  const playsAs = usePlaysAs();
  const arena = useArenaInfo() !== null; // P12: a v3 arena game, viewed by one of its players
  const r = view.result;
  if (!r) return null;

  const ctx = withLegendNames(copyCtx(state), playsAs);
  const text = resultCopy(r, ctx, state);
  const player = !ctx.spectator;
  const aborted = r.method === "aborted";
  const staleCancel = isStaleFriendCancel(r, state);
  // fix-r16 item 6: a fresh link is the creator's to send; the friend who joined through the link (friendSide) gets
  // Back to Play only. An unknown friend side reads as the creator's view (staleCancelCopy says "Your friend joined").
  const staleCancelCreator = staleCancel && state.friendSide !== ctx.me;
  const bot = state.mode === "BOT";
  const tournament = state.mode === "TOURNAMENT";
  // fix-r7 (staging run 9: New Challenge → Rematch → New Challenge in the first seconds): the opponent's presence as
  // the card shows it changes only after holding for STEADY_PRESENCE_MS (a flap at the end never flips the control).
  const oppOnline = steadyOppOnline;
  const humanRematchable = player && !aborted && !bot && (state.mode === "FRIEND" || state.mode === "ONLINE") && !state.rematch;
  // fix-r6: Rematch only while the server would take it (inside the window, opponent still in the room, never refused);
  // otherwise a new challenge with the same settings, colours swapped. Never an "offered" that reaches nobody.
  const canRematch = humanRematchable && windowOpen && oppOnline && !rematchClosed;
  const canRechallenge = humanRematchable && !canRematch;
  const oppDisplayName = ctx.names[ctx.me === "w" ? "b" : "w"];
  // (an abandonment's title already says the opponent left: no second line then)
  const closedReason = !canRechallenge ? null : !windowOpen ? REMATCH_CLOSED.window : r.method === "abandoned" ? null : REMATCH_CLOSED.left(oppDisplayName);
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
    <div
      ref={zoneRef}
      className="g-zone"
      style={{ gap: 12 }}
      data-g-result-zone=""
      // fix-r7 (staging run 9, 700 × 440: the card showed twice, in the panel and in the Result sheet over the board):
      // while this card's own sheet is open the panel's copy is not shown (game.css), so there is one card at a time.
      data-sheet-shown={!inSheet && sheetOpen ? "" : undefined}
      data-testid={inSheet ? "zone-result-sheet" : "zone-result"}
    >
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
          {moreBelow ? (
            // A real button (fix-r3, staging 2026-12-04 F4/m: on phones the cue was an overlay that assistive technology
            // could not see or press, aria-hidden with tabIndex -1): named "More below", focusable, it scrolls the card.
            <div className="g-morecue">
              <button type="button" onClick={scrollMore} data-testid={inSheet ? "result-more-below-sheet" : "result-more-below"}>
                {BUTTONS.moreBelow}
                <IconNext size={12} />
              </button>
            </div>
          ) : null}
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
              {staleCancel ? (
                // fix-r15: the designed Cancelled card (V3ChallengeShare `cancelled`): New Link, Back to Play.
                <>
                  {staleCancelCreator ? (
                    <Suspense
                      fallback={
                        <button type="button" className="g-btn-p" disabled data-testid="cancelled-new-link">
                          {BUTTONS.newLink}
                        </button>
                      }
                    >
                      <NewChallengeButton name={oppDisplayName} cancelled label={BUTTONS.newLink} testId="cancelled-new-link" />
                    </Suspense>
                  ) : null}
                  <Link className={staleCancelCreator ? "g-act" : "g-btn-p"} href={playHubV3 ? "/play?tab=friend" : "/play"} onClick={() => trackGame("game_over_cta", { cta: "back_to_play" })} data-testid="cancelled-back-to-play">
                    {BUTTONS.backToPlay}
                  </Link>
                </>
              ) : aborted && !tournament ? (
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
                  data-testid="rematch-button"
                >
                  <IconReload size={14} />
                  {BUTTONS.rematch}
                </button>
              ) : null}
              {canRechallenge ? (
                <Suspense
                  fallback={
                    <button type="button" className="g-act" disabled data-testid="new-challenge">
                      <IconReload size={14} />
                      {BUTTONS.newChallengeWith(oppDisplayName)}
                    </button>
                  }
                >
                  <NewChallengeButton name={oppDisplayName} />
                </Suspense>
              ) : null}
              {canRechallenge && closedReason ? (
                // fix-r7 (staging run 9: the button swapped with no word of why): the one-line reason under it.
                <span className="g-soft" style={{ fontSize: "0.8125rem", flexBasis: "100%" }} data-testid="rematch-closed-reason">
                  {closedReason}
                </span>
              ) : null}
              {bot && player ? (
                <>
                  <button type="button" className="g-act" onClick={() => {
                      trackGame("game_over_cta", { cta: "rematch" });
                      controller.offerRematch();
                    }}
                    disabled={creating !== null}
                    aria-busy={creating === "rematch" || undefined}
                    data-testid="bot-rematch"
                  >
                    {creating === "rematch" ? BUTTONS.starting : BUTTONS.rematchBot(ctx.me === "w" ? "b" : "w")}
                  </button>
                  {controller.restart ? (
                    <button type="button" className="g-act" onClick={() => {
                        trackGame("game_over_cta", { cta: "restart" });
                        controller.restart?.();
                      }}
                      disabled={creating !== null}
                      aria-busy={creating === "restart" || undefined}
                      data-testid="bot-restart"
                    >
                      {creating === "restart" ? BUTTONS.starting : BUTTONS.restart}
                    </button>
                  ) : null}
                  <CreateGameError style={{ flexBasis: "100%" }} />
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
      {inSheet ? null : (
        <>
          <span ref={probe} className="g-sheetprobe" aria-hidden="true" />
          <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
            {sheetOpen ? (
              <SheetContent title={BUTTONS.result} hideTitle data-testid="result-sheet">
                <GameOverCard slots={slots} inSheet />
              </SheetContent>
            ) : null}
          </Sheet>
        </>
      )}
    </div>
  );
}
