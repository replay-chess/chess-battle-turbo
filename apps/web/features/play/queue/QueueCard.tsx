"use client";
// The queue's aside (phase-09 plan §4.2; boards V3Queue, V3NoOpponent and the device variants): the status card of
// the eight states and its actions. The footer comes first in the DOM, so Cancel Search is the first focusable control;
// CSS shows it under the card. P11's "Play vs Bot Offline" is the optional `offlineAction` (coverage C-10): absent, the
// offline state shows no such button.
import Link from "next/link";
import { WifiOff } from "lucide-react";
import type { PositionPreview } from "@repo/contracts/http/challenges";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { QueueRows } from "./QueueRows";
import {
  clockText,
  elapsedMs,
  errorTitle,
  hubHref,
  poolOf,
  positionShort,
  QUEUE_COPY,
  rangeText,
  timeRow,
  type JoinInfo,
  type QueueModel,
  type QueueParams,
} from "./queue-machine";
import { ELAPSED_TICK_MS, useCountdown, useNowTick } from "./useCountdown";

export type OfflineAction = { label: string; href: string };

export type QueueCardProps = {
  model: QueueModel;
  params: QueueParams;
  /** The position on the board: the ack's, else the server render's. */
  preview: PositionPreview | null;
  onCancel: () => void;
  onRetry: () => void;
  onPlayBot: () => void;
  /** P11 passes `{label: "Play vs Bot Offline", href: "/play?tab=bot"}` when the engine works offline. */
  offlineAction?: OfflineAction;
  /** Demo routes: a fixed clock. */
  frozenNow?: number;
};

function SearchingEyebrow({ join, frozenNow }: { join: JoinInfo; frozenNow?: number }) {
  const now = useNowTick(true, ELAPSED_TICK_MS, frozenNow);
  return (
    <span className="qu-lbl" role="timer" aria-live="off" data-testid="queue-elapsed">
      <span className="qu-dot" aria-hidden="true" />
      {QUEUE_COPY.searching} · <span className="qu-mono">{clockText(elapsedMs(join, now))}</span>
    </span>
  );
}

/** fix-r5 F14: the wait is the skip of the opponent just played (`queue:held`), told plainly with its countdown. */
function HeldBanner({ until, offsetMs, frozenNow }: { until: number; offsetMs: number; frozenNow?: number }) {
  const now = useNowTick(true, ELAPSED_TICK_MS, frozenNow);
  const left = Math.max(0, Math.ceil((until - (now + offsetMs)) / 1_000));
  return (
    <Banner tone="info" live="off" data-testid="queue-held">
      {QUEUE_COPY.heldBanner(left)}
    </Banner>
  );
}

function RateLimited({ retryAt, onRetry, frozenNow }: { retryAt: number; onRetry: () => void; frozenNow?: number }) {
  const left = useCountdown(retryAt, 1_000, frozenNow);
  return (
    <>
      <p className="m-0 qu-soft" data-testid="queue-rate-limited">
        {QUEUE_COPY.rateLimitedBody(clockText(left + 999))}
      </p>
      <div>
        <Button variant="primary" disabled={left > 0} onClick={onRetry} data-testid="queue-retry">
          {QUEUE_COPY.tryAgain}
        </Button>
      </div>
    </>
  );
}

const BackToPlay = ({ params, variant = "secondary" }: { params: QueueParams; variant?: "secondary" | "text" }) => (
  <Button asChild variant={variant}>
    <Link href={hubHref(params)} data-testid="queue-back">
      {QUEUE_COPY.backToPlay}
    </Link>
  </Button>
);

export function QueueCard({ model, params, preview, onCancel, onRetry, onPlayBot, offlineAction, frozenNow }: QueueCardProps) {
  const pool = poolOf(model, params.tc);
  const rows = (
    <QueueRows
      time={timeRow(model, params.tc)}
      position={positionShort(preview)}
      rating={model.join ? rangeText(model.widened?.range ?? model.join.range) : ""}
    />
  );
  const searching = model.state === "searching" || model.state === "widened";

  let body: React.ReactNode;
  // fix-r5 F3 (staging 2026-12-16: at 592 × 723 and 768 × 723 "No Opponent Found"'s Try Again and Back to Play sat
  // below a 119–127 px scroller): the state's actions are pinned under the card (the footer, as Cancel Search), and
  // the card's text scrolls above them; a short card puts them in one row (queue.css).
  let actions: React.ReactNode = null;
  switch (model.state) {
    case "initializing":
      body = (
        <div className="qu-stack" data-testid="queue-card">
          <span className="qu-lbl">
            <Spinner size="sm" />
            {QUEUE_COPY.connecting}
          </span>
          <h1 className="qu-h1">{QUEUE_COPY.joining(pool)}</h1>
          {rows}
        </div>
      );
      break;
    case "searching":
    case "widened":
      body = (
        <div className="qu-head" data-testid="queue-card">
          {model.join ? <SearchingEyebrow join={model.join} frozenNow={frozenNow} /> : null}
          <div className="qu-title">
            <span className="qu-bigspin" aria-hidden="true" />
            <h1 className="qu-h1">{QUEUE_COPY.finding}</h1>
          </div>
          {rows}
          {model.held && model.join ? (
            <HeldBanner until={model.held.until} offsetMs={model.join.offsetMs} frozenNow={frozenNow} />
          ) : model.state === "widened" && model.widened ? (
            <Banner tone="info" live="off" data-testid="queue-widened">
              {QUEUE_COPY.widenedBanner(model.widened.range.plusMinus, model.widened.merged, pool)}
            </Banner>
          ) : null}
          {model.restarting ? (
            <Banner tone="warn" live="off" data-testid="queue-restarting">
              {QUEUE_COPY.restarting}
            </Banner>
          ) : null}
          {(model.join ? model.join.studySeconds > 0 : params.pos === "legend" && preview) ? <p className="qu-note qu-short-hide">{QUEUE_COPY.studyNote}</p> : null}
        </div>
      );
      break;
    case "cancelling":
      body = (
        <div className="qu-stack" data-testid="queue-card">
          <span className="qu-lbl">
            <Spinner size="sm" />
            {QUEUE_COPY.cancellingEyebrow}
          </span>
          <h1 className="qu-h1">{QUEUE_COPY.cancellingTitle}</h1>
        </div>
      );
      actions = <BackToPlay params={params} />;
      break;
    case "error": {
      const err = model.error;
      let detail: React.ReactNode;
      if (err?.kind === "in_game") {
        detail = <p className="m-0 qu-soft">{QUEUE_COPY.inGameBody}</p>;
        actions = (
          <>
            {err.gameRef ? (
              <Button asChild variant="primary">
                <Link href={`/game/${err.gameRef}`} data-testid="queue-return-game">
                  {QUEUE_COPY.returnToGame}
                </Link>
              </Button>
            ) : null}
            <BackToPlay params={params} />
          </>
        );
      } else if ((err?.kind === "rate_limited" || err?.kind === "bot_failed") && err.retryAt !== undefined) {
        detail = null;
        actions = <RateLimited retryAt={err.retryAt} onRetry={onRetry} frozenNow={frozenNow} />;
      } else if (err?.kind === "moved") {
        detail = <p className="m-0 qu-soft">{QUEUE_COPY.movedBody}</p>;
        actions = (
          <Button variant="primary" onClick={onRetry} data-testid="queue-search-here">
            {QUEUE_COPY.searchHere}
          </Button>
        );
      } else {
        detail = <p className="m-0 qu-soft">{err?.kind === "bot_failed" ? QUEUE_COPY.botFailedBody : QUEUE_COPY.errorBody}</p>;
        actions = (
          <>
            <Button variant="primary" onClick={onRetry} data-testid="queue-retry">
              {QUEUE_COPY.tryAgain}
            </Button>
            {err?.kind === "bot_failed" ? <BackToPlay params={params} /> : null}
          </>
        );
      }
      body = (
        <div className="qu-stack" data-testid="queue-card" data-variant={err?.kind ?? "default"} data-detail={err?.detail}>
          <span className="qu-lbl" data-tone="bad">
            {QUEUE_COPY.errorEyebrow}
          </span>
          <h1 className="qu-h1">{errorTitle(err)}</h1>
          {detail}
        </div>
      );
      break;
    }
    case "offline":
      body = (
        <div className="qu-stack" data-testid="queue-card">
          <span className="qu-lbl" data-tone="warn">
            <WifiOff aria-hidden="true" size={14} />
            {QUEUE_COPY.offlineEyebrow}
          </span>
          <h1 className="qu-h1">{QUEUE_COPY.offlineTitle}</h1>
          <p className="m-0 qu-soft">{QUEUE_COPY.offlineBody}</p>
        </div>
      );
      actions = (
        <>
          {offlineAction ? (
            <Button asChild variant="primary">
              <Link href={offlineAction.href} data-testid="queue-offline-action">
                {offlineAction.label}
              </Link>
            </Button>
          ) : null}
          <BackToPlay params={params} />
        </>
      );
      break;
    case "timeout":
      body = (
        <section className="qu-box" aria-labelledby="queue-timeout-title" data-testid="queue-card">
          <span className="qu-lbl">{QUEUE_COPY.timeoutEyebrow(clockText(model.searchedMs ?? 0))}</span>
          <h1 id="queue-timeout-title" className="qu-h1">
            {QUEUE_COPY.timeoutTitle}
          </h1>
          <p className="m-0 qu-soft" style={{ fontSize: "0.875rem" }}>
            {QUEUE_COPY.timeoutBody(pool, params.tc, model.widened?.merged ?? false)}
          </p>
        </section>
      );
      actions = (
        <>
          <Button variant="primary" size="lg" onClick={onPlayBot} data-testid="queue-play-bot">
            {QUEUE_COPY.playBot}
          </Button>
          <div className="qu-row">
            <Button variant="secondary" onClick={onRetry} data-testid="queue-retry">
              {QUEUE_COPY.tryAgain}
            </Button>
            <BackToPlay params={params} />
          </div>
        </>
      );
      break;
    case "creating":
      body = (
        <div className="qu-stack" data-testid="queue-card">
          <span className="qu-lbl">
            <Spinner size="sm" />
            {QUEUE_COPY.creatingEyebrow}
          </span>
          <h1 className="qu-h1">{QUEUE_COPY.creatingTitle}</h1>
        </div>
      );
      break;
    case "matched":
      body = null;
      break;
  }

  return (
    <div className="qu-side">
      <div className="qu-foot">
        {model.state === "initializing" || searching ? (
          <Button variant="secondary" size="lg" block onClick={onCancel} data-testid="queue-cancel">
            {QUEUE_COPY.cancel}
          </Button>
        ) : null}
      </div>
      {/* Focusable: on a short screen the card scrolls inside this region, and keyboard users must reach it (axe). */}
      <div className="qu-scroll rc-scroll" role="region" aria-label="Matchmaking" tabIndex={0}>
        {body}
      </div>
      {actions ? (
        <div className="qu-foot qu-acts" data-testid="queue-actions">
          {actions}
        </div>
      ) : null}
    </div>
  );
}
