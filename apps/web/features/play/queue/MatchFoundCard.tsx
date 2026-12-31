"use client";
// Match found (phase-09 plan §4.3; boards V3MatchFound and the device variants): who, which colour, the clock and
// whether it is rated (from `queue:matched`), the position (from the join ack), and the countdown to the server's
// `startsAt` in an SVG ring: `countdown` (3 → 2 → 1) then `ready` ("Starting"), and the screen opens the game a second
// later. Go to the Board opens it now and has the focus.
import { useEffect, useRef } from "react";
import { ArrowRight, Check } from "lucide-react";
import type { PositionPreview } from "@repo/contracts/http/challenges";
import { Button } from "@/components/ui/button";
import {
  countdownTotalMs,
  matchStateOf,
  positionDetail,
  QUEUE_COPY,
  RING_CIRCUMFERENCE,
  ringOffset,
  SIDE_WORD,
  tcLine,
  type MatchInfo,
  type MatchState,
} from "./queue-machine";
import { useCountdown } from "./useCountdown";

export type MatchFoundCardProps = {
  match: MatchInfo;
  /** The preset this tab queued with (the "Matched on your opponent's time control" line when the game's differs). */
  queuedTc: string;
  preview: PositionPreview | null;
  studySeconds: number;
  onGo: () => void;
  /** Demo routes: a fixed state and clock. */
  demoState?: MatchState;
  frozenNow?: number;
};

/** Remaining ms of the countdown and the match state; the demo pins them. */
export function useMatchClock(match: MatchInfo, demoState?: MatchState, frozenNow?: number): { remaining: number; state: MatchState } {
  const startsAtClient = match.startsAt - match.offsetMs;
  const live = useCountdown(startsAtClient, 100, frozenNow);
  if (demoState === "ready") return { remaining: 0, state: "ready" };
  if (demoState === "countdown") return { remaining: Math.max(1, live), state: "countdown" };
  return { remaining: live, state: matchStateOf(live) };
}

export function MatchFoundCard({ match, queuedTc, preview, studySeconds, onGo, demoState, frozenNow }: MatchFoundCardProps) {
  const { remaining, state } = useMatchClock(match, demoState, frozenNow);
  const total = countdownTotalMs(match);
  const goRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    goRef.current?.focus({ preventScroll: true });
  }, []);

  const opp = match.opponent;
  const oppRating = `${opp.rating}${opp.provisional ? "?" : ""}`;
  const study = studySeconds > 0;

  return (
    <div className="qu-side" data-testid="match-found" data-match={state}>
      <div className="qu-foot">
        <Button asChild variant="primary" size="lg" block>
          <a
            ref={goRef}
            href={`/game/${match.gameRef}`}
            data-testid="match-go"
            onClick={(e) => {
              e.preventDefault();
              onGo();
            }}
          >
            {QUEUE_COPY.goToBoard}
            <ArrowRight aria-hidden="true" />
          </a>
        </Button>
        <span className="qu-soft qu-tall text-center" style={{ fontSize: "0.75rem" }}>
          {QUEUE_COPY.opensItself}
        </span>
      </div>
      <div className="qu-scroll rc-scroll" role="region" aria-label="Match found" tabIndex={0}>
        <div className="qu-head qu-slidein">
          <span className="qu-lbl" data-tone="good">
            <Check aria-hidden="true" size={14} />
            {QUEUE_COPY.matchEyebrow}
          </span>
          <h1 className="qu-h1" data-testid="match-opponent">
            vs {opp.displayName} <span className="qu-mono">{oppRating}</span>
          </h1>
          <span style={{ fontSize: "0.9375rem" }} data-testid="match-line">
            You play <b className="font-semibold">{SIDE_WORD[match.you]}</b> · {tcLine(match.preset, match.rated)}
          </span>
          {match.pairCap ? (
            <span className="qu-soft" style={{ fontSize: "0.875rem" }} data-testid="match-casual-reason">
              {QUEUE_COPY.pairCapNote}
            </span>
          ) : null}
          {match.merged && match.preset !== queuedTc ? (
            <span className="qu-soft" style={{ fontSize: "0.875rem" }} data-testid="match-merged">
              {QUEUE_COPY.mergedNote}
            </span>
          ) : null}
          {preview ? (
            <div className="qu-pos qu-short-hide" data-testid="match-position">
              <span className="qu-lbl">Position</span>
              <span className="font-medium">{preview.name}</span>
              <span className="qu-soft" style={{ fontSize: "0.8125rem" }}>
                {positionDetail(preview)}
              </span>
            </div>
          ) : null}
          <div className="qu-count">
            <svg className="qu-ring" viewBox="0 0 36 36" width="44" height="44" aria-hidden="true">
              <g>
                <circle className="qu-ring__track" cx="18" cy="18" r="15" />
                <circle
                  className="qu-ring__arc"
                  cx="18"
                  cy="18"
                  r="15"
                  strokeDasharray={RING_CIRCUMFERENCE}
                  strokeDashoffset={ringOffset(remaining, total)}
                />
              </g>
            </svg>
            {state === "countdown" ? (
              <span role="timer" aria-live="off" className="flex flex-col">
                <span className="qu-lbl">{study ? QUEUE_COPY.studyStartsIn : QUEUE_COPY.gameStartsIn}</span>
                <span className="qu-mono qu-num" data-testid="match-count">
                  {Math.ceil(remaining / 1000)}
                </span>
              </span>
            ) : (
              <span className="flex flex-col">
                <span className="qu-lbl">{QUEUE_COPY.starting}</span>
                <span style={{ fontSize: "0.875rem" }}>{study ? QUEUE_COPY.readyStudy(studySeconds) : QUEUE_COPY.readyStart}</span>
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
