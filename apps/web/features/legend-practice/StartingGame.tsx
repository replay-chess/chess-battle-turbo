"use client";

// The legend game entry (phase-08 plan S14, S3 `starting`): the position's board from the catalogue with "Starting the
// game…", the engine prefetch, and PLAY-1 sent once on mount (`useStartLegendGame`), then `/game/<ref>`. The page
// (app/(app)/play/legend/[slug]) has already redirected to an unfinished game of this position (Q-G1).
// Errors (plan S14): 404 → "This position isn't available any more" + All Positions; 409 in_flight → retried once by
// the request; 429 → RetryCountdown, then Try Again; 5xx / network → the message with the request id + Try Again;
// 402 → the global paywall reaction (QueryProvider).

import { useEffect, useRef } from "react";
import Link from "next/link";
import { StaticBoard } from "@/components/board/StaticBoard";
import { BoardStage } from "@/components/layout/BoardStage";
import { ShellBackOverride } from "@/components/shell/back-override";
import { RetryCountdown } from "@/components/system/RetryCountdown";
import { Button } from "@/components/ui/button";
import { prefetchEngine } from "@/features/engine/prefetch";
import { ApiError } from "@/lib/api/errors";
import { startErrorLine } from "./start-error";
import type { LegendEntry } from "@repo/contracts/http/games";
import { useStartLegendGame } from "./useStartLegendGame";

export type StartingGameProps = {
  slug: string;
  entry: LegendEntry;
  color?: "w" | "b";
  fen: string;
  orientation: "w" | "b";
  /** "Kasparov vs Topalov". */
  title: string;
  /** "Wijk aan Zee · 1999 · White to move". */
  subtitle: string;
  /** Where Back goes: the position page, or the legend page for a legend entry. */
  back: { href: string; label: string };
};

export const UNAVAILABLE_TITLE = "This position isn't available any more";

export function StartingGame(props: StartingGameProps) {
  const start = useStartLegendGame();
  const sent = useRef(false);
  const { slug, entry, color } = props;

  useEffect(() => {
    prefetchEngine();
    if (sent.current) return;
    sent.current = true;
    start.mutate({ slug, entry, ...(color ? { color } : {}) });
  }, [start, slug, entry, color]);

  const err = start.error;
  const notFound = err instanceof ApiError && err.code === "not_found";
  const limited = err instanceof ApiError && err.status === 429;
  const failed = !!err && !notFound && !limited;
  const retry = () => start.mutate({ slug, entry, ...(color ? { color } : {}) });

  return (
    <>
      <ShellBackOverride target={{ key: "legends", href: props.back.href, label: props.back.label }} />
      <BoardStage
        label="Board"
        asideWidth="game"
        board={<StaticBoard fen={props.fen} orientation={props.orientation} label={`${props.title}. ${props.subtitle}.`} data-testid="starting-board" />}
        aside={
          <div className="flex h-full min-h-0 flex-col gap-3 p-4" data-testid="legend-starting">
            <span className="font-mono text-[0.6875rem] uppercase tracking-[0.12em] text-cb-text-soft">Legend practice</span>
            <h1 className="font-serif text-2xl leading-tight text-cb-text">{props.title}</h1>
            <p className="m-0 text-sm text-cb-text-soft">{props.subtitle}</p>
            {notFound ? (
              <div role="alert" className="flex flex-col gap-2" data-testid="legend-unavailable">
                <p className="m-0 font-medium text-cb-text">{UNAVAILABLE_TITLE}</p>
                <Button asChild variant="secondary">
                  <Link href="/legends/positions" prefetch={false}>
                    All Positions
                  </Link>
                </Button>
              </div>
            ) : limited ? (
              <div className="flex flex-col gap-2">
                <RetryCountdown error={err} onReady={retry} routeId="games.create" data-testid="legend-start-429" />
              </div>
            ) : failed ? (
              <div role="alert" className="flex flex-col gap-2" data-testid="legend-start-error">
                <p className="m-0 text-sm text-cb-text">
                  {startErrorLine(err)}
                  {err instanceof ApiError && err.requestId ? ` Request ${err.requestId}.` : ""}
                </p>
                <Button variant="secondary" onClick={retry}>
                  Try Again
                </Button>
              </div>
            ) : (
              <p role="status" className="m-0 text-sm text-cb-text" data-testid="legend-starting-status">
                Starting the game…
              </p>
            )}
          </div>
        }
      />
    </>
  );
}
