"use client";

// The swappable block at the top of the panel (desktop, iPad L) or under the board (phones, iPad P): plan 4.3
// "Zone" column. One component per zone; PanelZone picks by `view.zone` (precedence is game-core's).

import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { restartStage } from "@repo/game-core/client/viewState";
import { FIRST_MOVE_MS, GRACE_MS, STUDY_SECONDS_NON_INITIAL } from "@repo/game-core/constants";
import { isInitialFen } from "@repo/game-core/rules/chess";
import { useMediaQuery } from "@/components/ui/use-media-query";
import { friendAlreadyJoined, useCancelLegacyChallenge } from "@/lib/api/mutations/games";
import { useFlag } from "@/lib/flags/client";
import { COARSE_MQ } from "@/lib/layout/media-queries";
import { reviewHref } from "@/lib/routes";
import { ReviewEndedLazy } from "@/features/review/game-over/lazy";
import { useCountdown } from "../../clock/useCountdown";
import { alreadyEndedLine, BUTTONS, copyCtx, withLegendNames, ZONE } from "../../copy";
import { usePlaysAs } from "../playsAsContext";
import { reloadVisible } from "../../live/outbox";
import { useController, useGame, useView } from "../GameContext";
import { Ring } from "../Ring";
import { IconReload } from "../icons";

const noopSubscribe = () => () => {};
// fix-r6: an ended FRIEND / ONLINE game opened later offers a new challenge with the same settings (colours swapped).
const NewChallengeButton = lazy(() => import("../NewChallengeButton").then((m) => ({ default: m.NewChallengeButton })));

// P12 (phase-12 plan §4.6): the arena strip, the zone of a tournament game while no other zone is active.
export { TournamentStrip } from "./TournamentStrip";

export function LoadingZone() {
  return (
    <div className="g-zone" aria-busy="true" data-testid="zone-loading">
      <span className="g-lbl">{ZONE.loading}</span>
      <span className="g-sk" style={{ height: 12, width: "70%" }} />
      <span className="g-sk" style={{ height: 12, width: "45%" }} />
    </div>
  );
}

/** The server's automatic cancel time as the viewer's clock shows it ("14:52"). */
function clockTimeOf(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function WaitingZone() {
  const controller = useController();
  const ref = useGame((g) => g.state.ref);
  const startFen = useGame((g) => g.state.startFen);
  // fix-r13 item 3: the friend's seat is filled (they joined through the link) but they have not connected: the
  // challenge can no longer be cancelled (the server answers 409), so the zone says so instead of offering it.
  const opponent = useGame((g) => {
    const me = g.state.you.color;
    if (!me) return null;
    const p = g.state.players[me === "w" ? "b" : "w"];
    return p.ref ? p.displayName : null;
  });
  const staleAt = useGame((g) => g.state.staleAt ?? null);
  const [copied, setCopied] = useState(false);
  const cancelChallenge = useCancelLegacyChallenge();
  const refused = friendAlreadyJoined(cancelChallenge.error);
  // fix-r14 item 2b (staging 0492a43f: after a refused cancel the zone said "<name> has joined" under "Send this link…",
  // the link and Copy, with "Not joined yet" on the friend's bar): a refusal resyncs the game, and the socket re-reads
  // the empty seat (at most every 5 s per game), so the page gets the friend's seat and the cancel time; once more after
  // that window if the first resync came too early.
  useEffect(() => {
    if (!refused || opponent) return;
    controller.sync();
    const again = window.setTimeout(() => controller.sync(), 6_000);
    return () => window.clearTimeout(again);
  }, [refused, opponent, controller]);
  const origin = useSyncExternalStore(
    noopSubscribe,
    () => window.location.origin,
    () => "",
  );
  const link = `${origin}/join/${ref}`;
  const shown = link.replace(/^https?:\/\//, "");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the field is selectable */
    }
  };
  // Legacy POST /api/chess/cancel-game until P9 (plan 5.4); the mutation goes to /play when it settles.
  const cancel = () => cancelChallenge.mutate(ref);
  if (opponent || refused) {
    // One state: joined, waiting for them to connect, cancelled automatically at the server's time. No link, no cancel.
    return (
      <div className="g-zone" data-testid="zone-waiting" data-joined="true">
        <span className="g-lbl">
          <span className="g-dotp" aria-hidden="true" />
          {ZONE.friendJoinedLabel(opponent)}
        </span>
        <p className="g-body" role="status" data-testid="waiting-joined">
          {ZONE.friendJoined(opponent, staleAt !== null ? clockTimeOf(staleAt) : null)}
        </p>
      </div>
    );
  }
  return (
    <div className="g-zone" data-testid="zone-waiting">
      <span className="g-lbl">
        <span className="g-dotp" aria-hidden="true" />
        {ZONE.waitingLabel}
      </span>
      <p className="g-body">{ZONE.waitingBody(!isInitialFen(startFen))}</p>
      <div style={{ display: "flex", gap: 6 }}>
        <input className="g-inp" readOnly value={shown} aria-label={ZONE.challengeLink} onFocus={(e) => e.currentTarget.select()} />
        <button type="button" className="g-act" onClick={copy} data-testid="copy-challenge-link">
          {copied ? BUTTONS.copied : BUTTONS.copy}
        </button>
      </div>
      <button type="button" className="g-btn-t" onClick={cancel} disabled={cancelChallenge.isPending} data-testid="cancel-challenge">
        {BUTTONS.cancelChallenge}
      </button>
      {cancelChallenge.isError ? (
        <p className="g-body" role="alert" style={{ color: "var(--cb-bad)" }} data-testid="cancel-challenge-error">
          {ZONE.cancelFailed}
        </p>
      ) : null}
    </div>
  );
}

export function StudyZone() {
  const controller = useController();
  const view = useView();
  const state = useGame((g) => g.state);
  const ctx = copyCtx(state);
  // fix-r5 F12: no right-drag on a touch screen.
  const touch = useMediaQuery(COARSE_MQ);
  const study = state.study;
  const cd = useCountdown(study?.endsAt ?? null, controller.serverNow, STUDY_SECONDS_NON_INITIAL * 1000, state.serverNow);
  const last5 = view.modifiers.has("study_last5") || cd.ms <= 5_000;
  const meReady = ctx.spectator ? false : (study?.ready[ctx.me] ?? false);
  const card = state.position;
  return (
    <div className="g-zone g-study" data-variant="soft" data-testid="zone-study">
      <div className="g-zone__row">
        <Ring size={52} progress={cd.progress} />
        <div className="g-zone__col">
          <span className="g-lbl">{state.rematchOf ? ZONE.rematchStudyLabel(ctx) : ZONE.studyLabel}</span>
          <span
            className={`g-mono${last5 ? " g-big5" : ""}`}
            role="timer"
            aria-live="off"
            style={{ fontSize: "1.75rem", fontWeight: 500, lineHeight: 1.1 }}
            data-testid="study-countdown"
          >
            {cd.text}
          </span>
        </div>
      </div>
      {card ? (
        <div className="g-short-hide" style={{ display: "flex", flexDirection: "column", gap: 2, paddingTop: 8, borderTop: "1px solid var(--cb-border)" }}>
          <span style={{ fontWeight: 500 }}>{card.name}</span>
          <span className="g-body">
            {[card.event, card.year, card.afterLabel].filter((x) => x !== null && x !== "").join(" · ")}
          </span>
        </div>
      ) : null}
      <p className="g-body g-tall">{touch ? ZONE.studyBodyTouch : ZONE.studyBody}</p>
      {ctx.spectator ? null : (
        <button
          type="button"
          className="g-btn-t"
          onClick={() => controller.ready()}
          disabled={meReady}
          data-testid="study-ready"
        >
          {meReady ? ZONE.waitingForOpp(ctx) : BUTTONS.ready}
        </button>
      )}
    </div>
  );
}

export function AbortZone() {
  const controller = useController();
  const state = useGame((g) => g.state);
  const ctx = copyCtx(state);
  const fm = state.firstMove;
  const mine = !ctx.spectator && fm?.side === ctx.me;
  const cd = useCountdown(fm?.deadlineAt ?? null, controller.serverNow, FIRST_MOVE_MS, state.serverNow);
  return (
    <div className="g-zone" data-variant="row" style={{ justifyContent: "flex-start" }} data-testid="zone-abort">
      <Ring size={40} progress={cd.progress} />
      <div className="g-zone__col">
        <span className="g-lbl">{mine ? ZONE.firstMoveMine : ZONE.firstMoveTheirs(ctx)}</span>
        <span className="g-mono" style={{ fontSize: "1.125rem", fontWeight: 500 }} role="timer" aria-live="off">
          {cd.text}
        </span>
        {mine ? (
          <span className="g-tall g-soft" style={{ fontSize: "0.75rem" }}>
            {ZONE.abortNote}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function CoachZone() {
  const hint = useGame((g) => g.bot?.hint ?? null);
  const engineError = useGame((g) => g.bot?.engineError ?? false);
  const otherTab = useGame((g) => g.bot?.otherTab ?? false);
  const loading = useGame((g) => g.bot?.engineLoading ?? null);
  const controller = useController();
  if (engineError) {
    return (
      <div className="g-zone" role="alert" data-variant="soft" data-testid="zone-engine-error">
        <span className="g-body" style={{ color: "var(--cb-text)" }}>{ZONE.engineError}</span>
        <button type="button" className="g-act" style={{ alignSelf: "flex-start" }} onClick={() => controller.sync()}>
          {BUTTONS.tryAgain}
        </button>
      </div>
    );
  }
  if (loading && !otherTab) {
    const percent = loading.total > 0 ? Math.min(99, Math.floor((loading.loaded / loading.total) * 100)) : null;
    return (
      <div className="g-zone" role="status" data-variant="soft" data-testid="zone-engine-loading">
        <span className="g-body">{ZONE.engineLoading(percent)}</span>
      </div>
    );
  }
  if (otherTab) {
    return (
      <div className="g-zone" role="status" data-variant="soft" data-testid="zone-other-tab">
        <span style={{ fontWeight: 500 }}>{ZONE.otherTab}</span>
        <button type="button" className="g-act" style={{ alignSelf: "flex-start" }} onClick={() => controller.sync()}>
          {BUTTONS.useThisTab}
        </button>
      </div>
    );
  }
  if (!hint) return null;
  return (
    <div className="g-zone" data-testid="zone-coach">
      <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
        <span className="g-mono" aria-hidden="true" style={{ width: 24, height: 24, flex: "none", border: "1px solid var(--cb-border-strong)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "0.6875rem" }}>
          H
        </span>
        <span>{hint.text}</span>
      </div>
    </div>
  );
}

export function ViewingZone({ label }: { label: string }) {
  const dispatch = useController().store.dispatch;
  const flash = useGame((g) => g.flashBackToLive);
  return (
    <div className="g-zone" data-variant="dark" role="status" data-testid="zone-viewing">
      <span className="g-mono" style={{ fontSize: "0.6875rem", fontWeight: 500, letterSpacing: "0.1em", textTransform: "uppercase" }}>
        {ZONE.viewing(label)}
      </span>
      <button type="button" className="g-viewbtn" data-flash={flash ? "" : undefined} onClick={() => dispatch({ type: "view", ply: null })}>
        {BUTTONS.backToLive}
      </button>
    </div>
  );
}

export function ReconnectZone() {
  const controller = useController();
  const g = useGame((x) => x);
  // A restart in progress, or a game the restart froze (rejoined, waiting for the other player: plan 7.6 step 5). The
  // chip (InGameChips) reads the same stage, so the two never disagree about whether clocks are paused.
  const restarting = restartStage(g, controller.serverNow()) !== "none";
  const endsAt = g.disconnectedAt !== null ? g.disconnectedAt + GRACE_MS : null;
  const cd = useCountdown(restarting ? null : endsAt, Date.now, GRACE_MS);
  const me = g.state.you.color;
  const myClock = g.state.phase === "playing" && !!me && g.state.clocks.run === me;
  if (restarting) {
    return (
      <div className="g-zone" data-variant="soft" role="status" data-testid="zone-reconnect">
        <span className="g-lbl" style={{ color: "var(--cb-warn)" }}>
          <span className="g-dotp" aria-hidden="true" />
          {ZONE.restartLabel}
        </span>
        <span className="g-body">{ZONE.restartBody}</span>
      </div>
    );
  }
  const body = ZONE.reconnectBody(g.outbox?.san ?? null, myClock);
  return (
    <div className="g-zone" data-variant="soft" role="status" data-testid="zone-reconnect">
      <div className="g-zone__row" style={{ gap: 10 }}>
        <Ring size={36} progress={cd.progress} tone="warn" />
        <div className="g-zone__col">
          <span className="g-lbl" style={{ color: "var(--cb-warn)" }}>
            <span className="g-dotp" aria-hidden="true" />
            {ZONE.reconnecting}
          </span>
          <span className="g-mono" style={{ fontSize: "0.8125rem", textTransform: "uppercase" }}>
            {ZONE.reconnectWithin(cd.text)}
          </span>
        </div>
      </div>
      {body ? <p className="g-body">{body}</p> : null}
      {reloadVisible(g, Date.now()) ? (
        <button type="button" className="g-btn-t" onClick={() => controller.sync()} data-testid="reload-game">
          {BUTTONS.reloadGame}
        </button>
      ) : null}
    </div>
  );
}

export function DisconnectedZone() {
  const controller = useController();
  const state = useGame((g) => g.state);
  const ctx = copyCtx(state);
  const opp = state.players[ctx.me === "w" ? "b" : "w"];
  const cd = useCountdown(opp.graceEndsAt, controller.serverNow, GRACE_MS, state.serverNow);
  const oppToMove = state.turn !== ctx.me;
  return (
    <div className="g-zone" data-variant="soft" role="status" data-testid="zone-disc">
      <div className="g-zone__row" style={{ gap: 10 }}>
        <Ring size={36} progress={cd.progress} tone="warn" />
        <div className="g-zone__col">
          <span className="g-lbl" style={{ color: "var(--cb-warn)" }}>
            {ZONE.discLabel}
          </span>
          <span className="g-mono" style={{ fontSize: "0.8125rem" }}>
            {ZONE.discLine(ctx, cd.text)}
          </span>
        </div>
      </div>
      <p className="g-body g-tall">{ZONE.discBody(oppToMove)}</p>
    </div>
  );
}

export function ServerErrorZone() {
  const controller = useController();
  return (
    <div className="g-zone" data-variant="soft" role="alert" data-testid="zone-error">
      <span className="g-lbl" style={{ color: "var(--cb-bad)" }}>
        {ZONE.errorLabel}
      </span>
      <span style={{ fontWeight: 500 }}>{ZONE.errorTitle}</span>
      <span className="g-body">{ZONE.errorBody}</span>
      <button type="button" className="g-act" style={{ alignSelf: "flex-start" }} onClick={() => controller.sync()} data-testid="reload-game">
        <IconReload />
        {BUTTONS.reloadGame}
      </button>
    </div>
  );
}

export function EndedZone() {
  const view = useView();
  const state = useGame((g) => g.state);
  const ctx = withLegendNames(copyCtx(state), usePlaysAs());
  const player = !ctx.spectator;
  // P3 (P3-D29): the game's review replaces the legacy /analysis page with review-v3 on.
  const reviewV3 = useFlag("review-v3");
  return (
    <div className="g-zone" data-testid="zone-ended">
      <span style={{ fontWeight: 500 }}>{ZONE.endedTitle}</span>
      <span className="g-body">{alreadyEndedLine(view.result, ctx)}</span>
      {/* fix-r13 item 2 (staging 6707e9a3, 600×440: "Back to Play" overflowed its button and the row ran into the move
          list): the row wraps, and Back to Play keeps its label's width. */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }} data-testid="zone-ended-actions">
        {/* fix-r3 (staging 2026-12-04 minor 6): with review-v3 the link is labelled by the review that exists (analysed,
            analysing, too short, open), not "Analyse Game" for a game the coach already reviewed. */}
        {player && state.result?.method !== "aborted" && reviewV3 ? <ReviewEndedLazy /> : null}
        {player && state.result?.method !== "aborted" && !reviewV3 ? (
          <Link className="g-btn-p" href={reviewHref(state.ref, reviewV3, { from: "game_over" })} style={{ flex: "1 1 auto" }} data-testid="ended-review">
            {BUTTONS.analyse}
          </Link>
        ) : null}
        <Link className="g-act" href="/play" style={{ flex: "0 0 auto" }} data-testid="ended-back-to-play">
          {BUTTONS.backToPlay}
        </Link>
      </div>
      {/* fix-r6 (run 8: after a reload "This game has already ended" had no way to play the opponent again). */}
      {player && (state.mode === "FRIEND" || state.mode === "ONLINE") && state.result?.method !== "aborted" ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          <Suspense fallback={null}>
            <NewChallengeButton name={ctx.names[ctx.me === "w" ? "b" : "w"]} testId="ended-new-challenge" />
          </Suspense>
        </div>
      ) : null}
    </div>
  );
}

export function SpectatingZone() {
  const count = useGame((g) => g.state.spectators);
  return (
    <div className="g-zone" data-variant="row" data-testid="zone-spect">
      <span className="g-lbl" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
        {ZONE.watching(Math.max(1, count))}
      </span>
      <span className="g-soft" style={{ fontSize: "0.75rem" }}>
        {ZONE.spectBody}
      </span>
    </div>
  );
}
