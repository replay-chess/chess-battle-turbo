"use client";

// The P3 parts of P2's game-over card (phase-03 plan §4.7, §5.8; P3-D29; boards V3GameOverLegend and the V3Game
// over_* states, incl. over_analysing). Loaded lazily (lazy.tsx): /game/[ref] is at its 600 kB budget, so nothing here
// is in the route's first load. Mounted only with `review-v3` on.
//
//   ReviewPrimary        the CTA: disabled "Analysing · 64%" (spinner) → See What the Coach Thinks; Open Review when
//                        the analysis failed (or never ran); nothing for skipped games. It DRIVES useAnalysisProgress.
//   ReviewAccuracySlot   "Accuracy 91 · 1 moment to learn from" (final numbers only), the progress bar while analysing,
//                        "Review paused · retrying" after a failure.
//   ReviewCoachSlot      the one-sentence coach line (≤ 160 chars, aria-live polite). No VERIFIED tag on template text
//                        (P3-D16). P7 (phase-07 plan §4.5, D25 a): with `review-llm-text` the slot listens to
//                        `review:text_ready` for this game (A2 refetches, the verified LLM line fades in, 150 ms) and
//                        shows VERIFIED when A2 says the line passed the verifier (`review.coachLineVerified`).
//   ReviewLegendSlot     `over_legend`: the matched sentence, the outcome line, the move table (✓ / ×), Replay from Move
//                        N (→ /practice) and Compare with {Legend} (→ /review/<ref>/legend).
// Every slot reads the game from the card's context and renders nothing for spectators, aborted games or skipped
// analyses; an empty slot wrapper collapses (lazy.css).

import Link from "next/link";
import { useEffect, useRef } from "react";
import type { LegendSummaryDTO, ReviewStatusDTO } from "@repo/contracts/http/review";
import { trackCoach } from "@/lib/analytics/coach-events";
import { useFlag } from "@/lib/flags/client";
import { useReviewTextEvents } from "@/lib/realtime/handlers/coach";
import { useController, useGame, useView } from "@/features/game/screen/GameContext";
import { gameOverReviewPath } from "../paths";
import { bucket10, trackReview } from "../telemetry";
import {
  endedReviewLink,
  GAME_OVER_COPY,
  GAME_OVER_FRESH_MS,
  gameOverModel,
  legendLine,
  playedPlies,
  primaryLabel,
  replayLink,
  type GameOverModel,
} from "./model";
import { useAnalysisProgress } from "./useAnalysisProgress";

type GameFacts = { ref: string; plies: number; fresh: boolean; legend: boolean; demo: boolean };

/** The one export lazy.tsx loads: a slot or the primary by name (one dynamic stub on the eager side). */
export function ReviewPart({ part }: { part: "primary" | "accuracy" | "coach" | "legend" | "ended" }) {
  switch (part) {
    case "ended":
      return <ReviewEndedLink />;
    case "primary":
      return <ReviewPrimary />;
    case "accuracy":
      return <ReviewAccuracySlot />;
    case "coach":
      return <ReviewCoachSlot />;
    case "legend":
      return <ReviewLegendSlot />;
  }
}

/** The card's game, or null when the review slots do not apply (spectator, aborted, not over). */
function useGameFacts(): GameFacts | null {
  const controller = useController();
  const view = useView();
  const ref = useGame((g) => g.state.ref);
  const endedAt = useGame((g) => g.state.result?.endedAt ?? null);
  const position = useGame((g) => g.state.position !== null);
  const startPly = useGame((g) => g.state.startPly);
  const r = view.result;
  if (!r || r.spectator || r.method === "aborted") return null;
  const fresh = endedAt !== null && controller.serverNow() - endedAt < GAME_OVER_FRESH_MS;
  return { ref, plies: playedPlies(r.ply, startPly), fresh, legend: position, demo: controller.kind === "demo" };
}

function useStatus(facts: GameFacts, drive: boolean): ReviewStatusDTO | undefined {
  return useAnalysisProgress(facts.ref, {
    target: "status",
    drive,
    plies: facts.plies,
    fresh: facts.fresh,
    legend: facts.legend,
    demo: facts.demo,
  });
}

function useModel(facts: GameFacts, drive: boolean): GameOverModel {
  const status = useStatus(facts, drive);
  return gameOverModel({ status, plies: facts.plies, fresh: facts.fresh });
}

/**
 * P7: the status's coach line passed the LLM verifier. A2 carries it as `review.coachLineVerified` (optional on the wire;
 * the socket-built status leaves it out); absent → false, so template text never gets the tag.
 */
export function coachLineVerified(status: ReviewStatusDTO | undefined): boolean {
  const review = status?.review;
  return review?.ready === true && review.coachLine !== null && review.coachLineVerified === true;
}

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

export function ReviewPrimary() {
  const facts = useGameFacts();
  if (!facts) return null;
  return <Primary facts={facts} />;
}

function Primary({ facts }: { facts: GameFacts }) {
  const m = useModel(facts, true);
  const p = m.primary;
  // One polite live region for the card: "Analysis ready" with the headline and the coach line when it lands.
  const announce =
    m.status === "done" && m.accuracy?.kind === "done" ? [GAME_OVER_COPY.ready, m.accuracy.label, m.coachLine].filter(Boolean).join(". ") : "";
  return (
    <>
      <span className="sr-only" aria-live="polite" data-testid="review-announce">
        {announce}
      </span>
      {p ? <PrimaryButton facts={facts} m={m} p={p} /> : null}
    </>
  );
}

function PrimaryButton({ facts, m, p }: { facts: GameFacts; m: GameOverModel; p: NonNullable<GameOverModel["primary"]> }) {
  // "See What the Coach Thinks" only while the AI coach is on for the viewer (N9); the destination is the same.
  const coachOn = useFlag("coach");
  if (p.kind === "analysing") {
    return (
      <button type="button" className="g-btn-p rv-go-primary" disabled data-testid="review-analysing">
        <span className="g-spin" aria-hidden="true" />
        {GAME_OVER_COPY.analysing(p.pct)}
      </button>
    );
  }
  const coach = p.kind === "coach";
  return (
    <Link
      className="g-btn-p rv-go-primary"
      href={gameOverReviewPath(facts.ref)}
      prefetch={coach}
      onClick={() => trackReview("game_over_review_clicked", { status_at_click: m.status, has_coach_line: m.coachLine !== null, legend: m.legend !== null })}
      data-testid={coach ? "review-coach-cta" : "review-open"}
    >
      {primaryLabel(p.kind, coachOn)}
      <ArrowIcon />
    </Link>
  );
}

/**
 * The `already_ended` zone's review link (fix-r3): labelled by the review that exists (model.ts `endedReviewLink`). It
 * drives the status read (one A2 on mount; the zone has no result card to do it).
 */
export function ReviewEndedLink() {
  const facts = useGameFacts();
  if (!facts) return null;
  return <EndedLink facts={facts} />;
}

function EndedLink({ facts }: { facts: GameFacts }) {
  const coachOn = useFlag("coach");
  const status = useStatus(facts, true);
  const link = endedReviewLink(status, facts.plies, coachOn);
  if (link.kind === "too_short") {
    return (
      <span className="g-body" style={{ alignSelf: "center" }} data-testid="ended-too-short">
        {link.label}
      </span>
    );
  }
  return (
    <Link
      className="g-btn-p"
      href={gameOverReviewPath(facts.ref)}
      style={{ flex: "1 1 auto" }}
      prefetch={link.kind === "analysed"}
      data-testid="ended-review"
      data-review={link.kind}
    >
      {link.label}
    </Link>
  );
}

export function ReviewAccuracySlot() {
  const facts = useGameFacts();
  if (!facts) return null;
  return <Accuracy facts={facts} />;
}

function Accuracy({ facts }: { facts: GameFacts }) {
  const a = useModel(facts, false).accuracy;
  if (!a) return null;
  return (
    <div className="rv-go-acc" data-testid="review-accuracy">
      <span className="g-lbl">{a.label}</span>
      {a.kind === "analysing" ? (
        <div
          className="rv-go-bar"
          role="progressbar"
          aria-valuenow={a.pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={GAME_OVER_COPY.progressLabel}
        >
          <span style={{ width: `${a.pct}%` }} />
        </div>
      ) : null}
    </div>
  );
}

export function ReviewCoachSlot() {
  const facts = useGameFacts();
  if (!facts) return null;
  return <Coach facts={facts} />;
}

function Coach({ facts }: { facts: GameFacts }) {
  const status = useStatus(facts, false);
  const line = gameOverModel({ status, plies: facts.plies, fresh: facts.fresh }).coachLine;
  const verified = line !== null && coachLineVerified(status);
  const llmText = useFlag("review-llm-text");
  useReviewTextEvents(facts.ref, { enabled: llmText && !facts.demo && status?.analysis.status === "done" });
  // The line fades in when the coach's text replaces the template while the card is on screen, never on load.
  const firstVerified = useRef(verified);
  const reported = useRef<boolean | null>(null);
  useEffect(() => {
    if (!llmText || facts.demo || line === null || reported.current === verified) return;
    reported.current = verified;
    trackCoach("review_text_viewed", { source: verified ? "llm" : "template", verified, surface: "game_over" });
  }, [llmText, facts.demo, line, verified]);
  if (!line) return null;
  // Announced by the primary's live region (it exists before the line arrives; this slot does not).
  return (
    <div className="rv-go-coach" data-testid="review-coach-line" data-verified={verified ? "" : undefined}>
      <span className="rv-go-rk" aria-hidden="true">
        {GAME_OVER_COPY.coachMarker}
      </span>
      <span key={verified ? "llm" : "template"} className={verified !== firstVerified.current ? "flex flex-col items-start gap-1.5 animate-[rc-fade_150ms_ease-out] motion-reduce:animate-none" : "flex flex-col items-start gap-1.5"}>
        <span className="rv-go-coach__text">{line}</span>
        {verified ? (
          <span
            className="inline-flex items-center gap-1 border border-cb-good/45 bg-cb-surface px-1.5 py-0.5 font-mono text-[0.625rem] font-medium tracking-[0.12em] text-cb-good"
            data-testid="review-coach-verified"
          >
            <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12l5 5 9-10" />
            </svg>
            VERIFIED
          </span>
        ) : null}
      </span>
    </div>
  );
}

export function ReviewLegendSlot() {
  const facts = useGameFacts();
  if (!facts || !facts.legend) return null;
  return <Legend facts={facts} />;
}

function Legend({ facts }: { facts: GameFacts }) {
  const c = useModel(facts, false).legend;
  if (!c) return null;
  return <LegendBlock c={c} />;
}

/** The `over_legend` block (exported for the /dev/ui demo). */
export function LegendBlock({ c }: { c: LegendSummaryDTO }) {
  const line = legendLine(c);
  const replay = replayLink(c);
  return (
    <div className="rv-go-legend" data-testid="review-legend">
      <span className="g-lbl rv-go-legend__lbl">{GAME_OVER_COPY.legendLabel}</span>
      {line.kind === "followed" ? (
        <span className="rv-go-legend__line">{line.text}</span>
      ) : (
        <span className="rv-go-legend__line">
          {line.lead}
          {line.matched === null ? null : <b>{line.matched}</b>}
          {line.middle}
          <span className="g-mono">{line.yours}</span>
          {line.between}
          <span className="g-mono rv-go-legend__theirs">{line.theirs}</span>
          {line.end}
        </span>
      )}
      <span className="rv-go-legend__outcome">{c.outcomeLine}</span>
      {c.rows.length > 0 ? (
        <div className="rv-go-lgrid" role="table" aria-label={`Your moves and ${c.legendName}’s`}>
          <div role="row" className="rv-go-lgrid__row">
            <span role="columnheader" className="g-lbl">
              <span className="sr-only">Move</span>
            </span>
            <span role="columnheader" className="g-lbl">
              You
            </span>
            <span role="columnheader" className="g-lbl rv-go-legend__theirs">
              {c.legendName}
            </span>
            <span role="columnheader">
              <span className="sr-only">Same move</span>
            </span>
          </div>
          {c.rows.map((r) => (
            <div role="row" className="rv-go-lgrid__row" key={r.n}>
              <span role="cell" className="rv-go-lgrid__n">
                {r.n}
              </span>
              <span role="cell">{r.yours}</span>
              <span role="cell" className="rv-go-legend__theirs">
                {r.legend}
              </span>
              <span role="cell" className="rv-go-lgrid__mark" data-mark={r.mark}>
                {r.mark === "match" ? "✓" : r.mark === "split" ? "×" : ""}
                <span className="sr-only">{r.mark === "match" ? "same move" : r.mark === "split" ? "left the path" : ""}</span>
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {replay ? (
        <Link
          className="g-btn-t rv-go-legend__replay"
          href={replay.href}
          prefetch={false}
          onClick={() => trackReview("game_over_replay_clicked", { divergence_ply_bucket: bucket10(replay.ply) })}
          data-testid="legend-replay"
          data-hit="44"
        >
          {replay.label}
        </Link>
      ) : null}
      <Link
        className="g-act rv-go-legend__compare"
        href={c.compareHref}
        prefetch={false}
        onClick={() => trackReview("legend_compare_opened", { from: "game_over", status: c.status })}
        data-testid="legend-compare"
      >
        {GAME_OVER_COPY.compareWith(c.legendName)}
      </Link>
    </div>
  );
}
