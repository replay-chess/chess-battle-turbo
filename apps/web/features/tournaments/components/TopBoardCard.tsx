"use client";
// The top board (phase-12 plan §4.4 "Top board states", §8.12): the live game of the best-ranked player with its player
// bars and running clock (interpolated on the shared ticker from `clocks.at`), the pairing details beside it on desktop
// (hidden at ≤ 620 px high and on phones), [Watch] and [Watch This Game] → `/game/{ref}?spectate=1` (signed out →
// sign-in). No live game → the small empty state; before the watch ack (or the snapshot hint) → a skeleton square.
// The board is a static SVG (StaticBoard), sized by the card's container (BoardStage sizing: clamp(220px, min(colW −
// 32px, regionH − 2 × 34 − 40), 560px) beside the details; the phone fills the panel).
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Eye } from "lucide-react";
import type { TopBoardView } from "@repo/contracts/http/tournaments";
import { StaticBoard } from "@/components/board/StaticBoard";
import type { Sq } from "@/components/board/types";
import { Avatar } from "@/components/ui/avatar";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { mmss, ordinal, sideDetail, topBoardHeading, topBoardLabel, TOURNAMENT_BUTTONS as B, TOURNAMENT_COPY as C, TOURNAMENT_HEADINGS as H } from "../copy";
import { useNow } from "../useNow";
import { FireBadge } from "./FireBadge";
import { trackTournament } from "../telemetry";

export type TopBoardCardProps = {
  board: TopBoardView | null;
  /** A watch ack or a top_board event arrived (else the snapshot hint stands in, or the skeleton). */
  known: boolean;
  clockLabel: string;
  serverNow?: number | null;
  frozenNow?: number;
  /** Signed in: watching a game needs a session (members); signed out → the sign-in link. */
  signedIn: boolean;
  className?: string;
};

export function spectateHref(gameRef: string, signedIn: boolean): string {
  const target = `/game/${gameRef}?spectate=1`;
  return signedIn ? target : `/sign-in?redirect_url=${encodeURIComponent(target)}`;
}

function clockOf(board: TopBoardView, side: "w" | "b", now: number): number {
  const c = board.clocks;
  if (!c) return 0;
  return c.run === side ? Math.max(0, c[side] - Math.max(0, now - c.at)) : c[side];
}

function Bar({ board, side, now }: { board: TopBoardView; side: "w" | "b"; now: number }) {
  const p = side === "w" ? board.white : board.black;
  const running = board.clocks?.run === side;
  return (
    <div className="tn-pbar" data-testid={`top-bar-${side}`}>
      <Avatar name={p.displayName} src={p.avatarUrl} size={28} seed={p.ref ?? p.displayName} />
      <span className="tn-clamp" style={{ flex: "1 1 auto" }}>
        {p.displayName}{" "}
        <span className="tn-mono tn-soft" style={{ fontSize: "0.75rem" }}>
          {[p.rating, p.rank ? ordinal(p.rank).toUpperCase() : null].filter(Boolean).join(" · ")}
        </span>
      </span>
      {p.fire ? <FireBadge /> : null}
      <span className="tn-clk" data-run={running ? "" : undefined} aria-label={`${side === "w" ? "White" : "Black"} clock ${mmss(clockOf(board, side, now))}`}>
        {mmss(clockOf(board, side, now))}
      </span>
    </div>
  );
}

/** How often the board's accessible label may change (phase-12 plan §8.12: at most one update per 5 s). */
export const TOP_BOARD_LABEL_MS = 5_000;

/**
 * `value`, changing at most once per `ms`: a change inside the window is held and shown when it ends (the latest one
 * wins). The top board's label names the last move, so without this it changed on every move of a fast game.
 */
export function useThrottledLabel(value: string, ms = TOP_BOARD_LABEL_MS): string {
  const [shown, setShown] = useState(value);
  const lastAt = useRef(0);
  useEffect(() => {
    if (value === shown) return;
    const wait = lastAt.current + ms - Date.now();
    const apply = () => {
      lastAt.current = Date.now();
      setShown(value);
    };
    if (wait <= 0) {
      apply();
      return;
    }
    const id = setTimeout(apply, wait);
    return () => clearTimeout(id);
  }, [value, shown, ms]);
  return shown;
}

/**
 * A side of the pairing details: the name on its own line (an ellipsis when long) over "10th · 6 pts", which never
 * breaks (verify-1-cycle-2 UI 9: the one-line "name · 10th · 6 pts" wrapped into "… · 10th · / 6 pts" with an orphan).
 * Read as one sentence ("pawnstorm22 · 10th · 6 pts").
 */
function SideDetail({ name, rank, score }: { name: string; rank: number | null; score: number }) {
  return (
    <span className="tn-kv__v">
      <span className="tn-kv__name">{name}</span>
      <span className="sr-only"> · </span>
      <span className="tn-kv__sub tn-num">{sideDetail("", rank, score)}</span>
    </span>
  );
}

export function TopBoardCard({ board, known, clockLabel, serverNow, frozenNow, signedIn, className }: TopBoardCardProps) {
  const now = useNow({ serverNow, frozenNow });
  const label = useThrottledLabel(board ? topBoardLabel(board.white.displayName, board.black.displayName, board.moveNo, board.lastMove) : "");
  const watch = board ? spectateHref(board.gameRef, signedIn) : null;
  const onFire = board ? [board.white, board.black].find((p) => p.fire) : undefined;
  return (
    <section className={className ? `tn-card tn-top ${className}` : "tn-card tn-top"} aria-labelledby="tn-top-h" data-testid="top-board" data-state={board ? "live" : known ? "empty" : "loading"}>
      <div className="tn-row-gap" style={{ justifyContent: "space-between" }}>
        <h2 id="tn-top-h" className="tn-lbl">
          {topBoardHeading(board?.moveNo ?? null)}
        </h2>
        {watch ? (
          <Link className={buttonVariants({ variant: "text", size: "sm" })} href={watch} prefetch={false} onClick={() => trackTournament("tournament_top_board_watch_clicked", {})} data-testid="top-watch">
            <Eye aria-hidden="true" />
            {B.watch}
          </Link>
        ) : null}
      </div>
      <div className="tn-top__body">
        {board ? (
          <>
            <div className="tn-top__board">
              <Bar board={board} side="b" now={now} />
              <StaticBoard
                fen={board.fen}
                orientation="w"
                lastMove={board.lastMove as readonly [Sq, Sq] | null}
                label={label || topBoardLabel(board.white.displayName, board.black.displayName, board.moveNo, board.lastMove)}
                className="tn-top__boardsq"
                data-testid="top-board-svg"
              />
              <Bar board={board} side="w" now={now} />
            </div>
            <div className="tn-det tn-short-hide" aria-label={H.pairingDetails} role="group">
              <span className="tn-lbl">{H.pairing}</span>
              <div>
                <div className="tn-kv">
                  <span className="tn-soft">White</span>
                  <SideDetail name={board.white.displayName} rank={board.white.rank} score={board.white.score} />
                </div>
                <div className="tn-kv">
                  <span className="tn-soft">Black</span>
                  <SideDetail name={board.black.displayName} rank={board.black.rank} score={board.black.score} />
                </div>
                <div className="tn-kv">
                  <span className="tn-soft">Games</span>
                  <span className="tn-num">
                    {board.gamesPlayed.w} · {board.gamesPlayed.b}
                  </span>
                </div>
                <div className="tn-kv">
                  <span className="tn-soft">Time control</span>
                  <span>{clockLabel}</span>
                </div>
              </div>
              {onFire ? (
                <p className="tn-p tn-small tn-row-gap" style={{ flexWrap: "wrap" }}>
                  <FireBadge />
                  <span>{C.streakOnFire(onFire.displayName)}</span>
                </p>
              ) : null}
              <Link className={buttonVariants({ variant: "secondary" })} style={{ alignSelf: "flex-start" }} href={watch!} prefetch={false}>
                {B.watchThisGame}
              </Link>
            </div>
          </>
        ) : known ? (
          <EmptyState size="card" title={C.noTopGame} headingLevel={3} className="m-auto max-w-sm" data-testid="top-board-empty" />
        ) : (
          <div className="tn-top__board" aria-busy="true">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="aspect-square w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        )}
      </div>
    </section>
  );
}
