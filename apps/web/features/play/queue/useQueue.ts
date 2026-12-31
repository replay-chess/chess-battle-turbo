"use client";
// The queue screen's socket side (phase-09 plan §4.2, §4.3, §5.3 queue row, §5.5, §5.6, §7.3, §10.1). It holds the
// connection with the critical "queue" hold (never dropped while the tab is hidden), marks this tab as the one that
// searches (other tabs then toast "Match found in another tab"), and registers a re-subscription with
// `RealtimeConnection.room`, so every (re)connect re-sends `queue:join {…, since}` and the wait carries over. It never
// calls /api/matchmaking: matchmaking lives in the socket server's memory.
//
// Socket answers → queue-machine events: ack ok / error / 5 s timeout, `queue:status` (widened), `queue:matched`,
// `queue:timeout`, `queue:moved`, `server:restarting`, and `game:error {code: "internal"}` (the matchmaker gave up
// creating the game). The screen's own effects: Cancel → `queue:leave` (≤ 2 s) → the hub; `not_member` → /pricing;
// match found → prefetch the game, then `/game/<ref>` one second after `startsAt`; Play Against Bot → POST /api/games.
import { useEffect, useReducer, useRef } from "react";
import { useRouter } from "next/navigation";
import type { EventProps, PlayClientEventName } from "@repo/analytics";
import type { PositionPreview } from "@repo/contracts/http/challenges";
import type { QueueHeldEvent, QueueMatchedEvent, QueueStatusEvent, QueueTimeoutEvent } from "@repo/contracts/socket/queue";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";
import { ApiError } from "@/lib/api/errors";
import { useCreateBotGame } from "@/lib/api/mutations/games";
import { renewHref } from "@/lib/play/renew";
import { getRealtime, RealtimeError } from "@/lib/realtime/connection";
import { refreshRealtimeToken } from "@/lib/realtime/handlers/entitlement";
import { markQueueingHere, matchedGameRef } from "@/lib/realtime/handlers/queue";
import { useConnection } from "@/lib/realtime/useConnection";
import { loadFrameValidator } from "@/lib/realtime/validate.dev";
import { useOnline } from "@/components/shell/use-online";
import { claimGameOpen } from "./open-once";
import {
  CONNECT_GIVE_UP_MS,
  elapsedMs,
  fallbackTarget,
  groupOfPreset,
  hubHref,
  initialModel,
  isSearchState,
  JOIN_RATE_RETRY_MAX_MS,
  JOIN_SPACING_MS,
  LEAVE_WAIT_MS,
  matchRemainingMs,
  queueHref,
  queueReducer,
  ratingBucket,
  READY_NAVIGATE_MS,
  QUEUE_WIRE_COLOR,
  type QueueModel,
  type QueueParams,
} from "./queue-machine";

/** A draining server: try the join again after this (the reconnect usually comes first). */
export const DRAIN_RETRY_MS = 3_000;
/** After a match the "queue" hold outlives the screen this long, so the game route reuses the live socket. */
export const MATCH_HOLD_MS = 5_000;

export function trackQueue<N extends PlayClientEventName>(name: N, props: EventProps<N>): void {
  try {
    pushToTelemetrySink(name, props as Record<string, unknown>);
    if (typeof window === "undefined") return;
    const p = window.location.pathname;
    if (p === "/dev" || p.startsWith("/dev/")) return;
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks the page.
  }
}

const validate = (event: string, frame: unknown) => {
  if (process.env.NODE_ENV !== "production") void loadFrameValidator().then((v) => v?.(event, frame));
};

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object";

export type UseQueueOptions = {
  params: QueueParams;
  /** False on the demo routes: no socket, no requests. */
  enabled: boolean;
  /** The viewer's pool rating from the server render (the bot's strength before an ack). */
  rating: number;
  /** The server render's position of the day (the bot fallback's start before an ack). */
  preview: PositionPreview | null;
};

export type QueueApi = {
  model: QueueModel;
  cancel: () => void;
  /** Try Again, Search Here Instead (and Try Again of a failed bot game). */
  retry: () => void;
  playBot: () => void;
  goToBoard: () => void;
};

export function useQueue({ params, enabled, rating, preview }: UseQueueOptions): QueueApi {
  const router = useRouter();
  const [model, dispatch] = useReducer(queueReducer, undefined, initialModel);
  const conn = useConnection();
  const online = useOnline();
  const createBot = useCreateBotGame({ navigate: false });

  const modelRef = useRef(model);
  const lastJoinAt = useRef(0);
  const joinGen = useRef(0);
  /** `not_allowed` once: the socket's token predates play-hub-v3 for this member (no `r`); one fresh token, one retry. */
  const tokenRefreshed = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reported = useRef<{ joinedAt: number | null; error: object | null; match: string | null }>({ joinedAt: null, error: null, match: null });
  /** The game this screen already navigated to (open-once.ts): the timer and Go to the Board open it once. */
  const opened = useRef<string | null>(null);
  useEffect(() => {
    modelRef.current = model;
  });

  // Sends `queue:join` (or schedules it): the room's rejoin after every connect, and every new attempt.
  const joinRef = useRef<() => Promise<void>>(async () => undefined);
  useEffect(() => {
    joinRef.current = async () => {
      const rt = getRealtime();
      const m = modelRef.current;
      if (!rt || !rt.isLive() || !isSearchState(m.state)) return;
      if (retryTimer.current) clearTimeout(retryTimer.current);
      retryTimer.current = null;
      const wait = lastJoinAt.current + JOIN_SPACING_MS - Date.now();
      if (wait > 0) {
        retryTimer.current = setTimeout(() => void joinRef.current(), wait);
        return;
      }
      const gen = ++joinGen.current;
      const sentAt = Date.now();
      lastJoinAt.current = sentAt;
      const later = (ms: number) => {
        retryTimer.current = setTimeout(() => void joinRef.current(), ms);
      };
      try {
        const ack = await rt.command("queue:join", {
          tc: params.tc,
          position: params.pos,
          // fix-r25: always random. Still sent: a socket server from before the change requires the field.
          color: QUEUE_WIRE_COLOR,
          ...(m.since !== null ? { since: m.since } : {}),
        });
        if (gen !== joinGen.current) return; // a newer join (a reconnect) answers instead
        const clientNow = Date.now();
        if (ack.ok) {
          const before = reported.current.joinedAt;
          dispatch({ type: "ack_ok", ack, clientNow, sentAt });
          if (before !== ack.joinedAt) {
            reported.current.joinedAt = ack.joinedAt;
            trackQueue("queue_joined", {
              pool: ack.pool,
              tc: ack.preset,
              position_mode: ack.preview ? "legend" : "start",
              color: "random",
              rating_bucket: ratingBucket(ack.rating.value),
              provisional: ack.rating.provisional,
              ack_ms: Math.min(86_400_000, Math.max(0, clientNow - sentAt)),
            });
          }
          return;
        }
        if (ack.code === "rate_limited" && (ack.retryAfterMs ?? 0) <= JOIN_RATE_RETRY_MAX_MS) {
          // The command's own 1-per-2-s window (a reconnect right after a join): try again, silently.
          later(Math.max(250, ack.retryAfterMs ?? JOIN_SPACING_MS));
          return;
        }
        if (ack.code === "not_allowed" && !tokenRefreshed.current) {
          tokenRefreshed.current = true;
          if (await refreshRealtimeToken(rt)) {
            later(0);
            return;
          }
        }
        if (ack.code === "draining") {
          dispatch({ type: "restarting" });
          later(DRAIN_RETRY_MS);
          return;
        }
        dispatch({ type: "ack_error", code: ack.code, retryAfterMs: ack.retryAfterMs, gameRef: ack.gameRef, clientNow });
      } catch (err) {
        if (gen !== joinGen.current) return;
        // The socket dropped while the ack was pending: the reconnect re-runs this join.
        if (!rt.isLive()) return;
        if (err instanceof RealtimeError && err.code === "timeout") dispatch({ type: "ack_timeout" });
      }
    };
  });

  // The hold, the tab marker, the event handlers and the re-subscription: one search per mount.
  useEffect(() => {
    if (!enabled) return;
    const rt = getRealtime();
    if (!rt) return;
    const releaseHold = rt.acquire("queue");
    const offs = [
      rt.on<unknown>("queue:status", (frame) => {
        validate("queue:status", frame);
        if (!isObj(frame) || !isObj(frame.range)) return;
        const f = frame as QueueStatusEvent;
        const m = modelRef.current;
        if (m.state === "searching" && m.join) trackQueue("queue_widened", { elapsed_ms: Math.min(86_400_000, elapsedMs(m.join, Date.now())) });
        dispatch({ type: "status", range: f.range, merged: f.merged === true });
      }),
      // fix-r5 F14: the only compatible opponent is held back as the one just played (an older server never sends it).
      rt.on<unknown>("queue:held", (frame) => {
        validate("queue:held", frame);
        if (!isObj(frame) || typeof frame.until !== "number") return;
        dispatch({ type: "held", until: (frame as QueueHeldEvent).until, clientNow: Date.now() });
      }),
      rt.on<unknown>("queue:matched", (frame) => {
        validate("queue:matched", frame);
        if (!matchedGameRef(frame)) return;
        dispatch({ type: "matched", event: frame as QueueMatchedEvent, clientNow: Date.now() });
      }),
      rt.on<unknown>("queue:timeout", (frame) => {
        validate("queue:timeout", frame);
        const f = (isObj(frame) ? frame : {}) as Partial<QueueTimeoutEvent>;
        const m = modelRef.current;
        if (isSearchState(m.state)) trackQueue("queue_timeout", { pool: m.join?.pool ?? groupOfPreset(params.tc), tc: params.tc });
        dispatch({ type: "timeout", searchedMs: typeof f.searchedMs === "number" ? f.searchedMs : 0 });
      }),
      rt.on<unknown>("queue:moved", (frame) => {
        validate("queue:moved", frame);
        dispatch({ type: "moved" });
      }),
      rt.on<unknown>("server:restarting", () => dispatch({ type: "restarting" })),
      rt.on<unknown>("game:error", (frame) => {
        // The matchmaker's creation gave up (WP-C: `game:error {ref, code: "internal"}` to each joining socket).
        if (isObj(frame) && frame.code === "internal") dispatch({ type: "creation_failed" });
        // A live game of this member started elsewhere (a friend game in another tab): the search ended server-side.
        if (isObj(frame) && frame.code === "already_in_game") {
          const gameRef = typeof frame.ref === "string" ? frame.ref : undefined;
          dispatch({ type: "ack_error", code: "already_in_game", gameRef, clientNow: Date.now() });
        }
      }),
    ];
    const leaveRoom = rt.room(`queue:${params.tc}:${params.pos}`, () => joinRef.current(), () => undefined);
    return () => {
      for (const off of offs) off();
      leaveRoom();
      if (retryTimer.current) clearTimeout(retryTimer.current);
      const m = modelRef.current;
      // Back, a route change or a closed tab leaves the queue (a dropped socket is removed after the server's grace).
      if (m.state !== "matched") rt.emit("queue:leave", {});
      if (m.state === "matched") setTimeout(releaseHold, MATCH_HOLD_MS);
      else releaseHold();
    };
  }, [enabled, params.tc, params.pos]);

  // This tab handles `queue:matched` itself while it owns the search; once the search moved to another tab, the
  // shell's other-tab toast takes over here (useQueueElsewhere).
  const moved = model.state === "error" && model.error?.kind === "moved";
  useEffect(() => {
    if (!enabled || moved) return;
    return markQueueingHere();
  }, [enabled, moved]);

  // Try Again, Search Here Instead, back online: a new `queue:join` (the first one comes from the room).
  useEffect(() => {
    if (enabled && model.attempt > 0) void joinRef.current();
  }, [enabled, model.attempt]);

  // 10 s without a live socket while joining → error (connect).
  useEffect(() => {
    if (!enabled || model.state !== "initializing" || conn === "live") return;
    const t = setTimeout(() => dispatch({ type: "connect_failed" }), CONNECT_GIVE_UP_MS);
    return () => clearTimeout(t);
  }, [enabled, model.state, conn]);

  // The browser's network state (P1 `useOnline`): offline while searching; back online rejoins with `since`.
  useEffect(() => {
    if (!enabled) return;
    dispatch({ type: online ? "online" : "offline" });
  }, [enabled, online]);

  // Cancel: `queue:leave` (≤ 2 s), then the hub with the same selections, unless a match arrived meanwhile.
  const leaving = useRef(false);
  useEffect(() => {
    if (model.state !== "cancelling") leaving.current = false;
    if (!enabled || model.state !== "cancelling" || leaving.current) return;
    leaving.current = true;
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      if (modelRef.current.state === "cancelling") router.replace(hubHref(params));
    };
    const rt = getRealtime();
    const t = setTimeout(go, LEAVE_WAIT_MS);
    if (rt?.isLive()) void rt.command("queue:leave", {}, LEAVE_WAIT_MS).then(go, go);
    else go();
    return () => {
      // Unmounted (Back to Play clicked) or the match arrived: nothing navigates any more.
      done = true;
      clearTimeout(t);
      leaving.current = false;
    };
  }, [enabled, model.state, router, params]);

  // Errors: telemetry once per error; `not_member` leaves for the pricing page.
  useEffect(() => {
    if (!enabled || model.state !== "error" || !model.error || reported.current.error === model.error) return;
    reported.current.error = model.error;
    if (model.error.kind === "paywall") {
      router.replace(renewHref("expired", queueHref(params)));
      return;
    }
    trackQueue("queue_error", { code: model.error.code });
  }, [enabled, model.state, model.error, router, params]);

  // Match found: prefetch the game, then open it one second after the server's `startsAt`.
  const match = model.match;
  useEffect(() => {
    if (!enabled || model.state !== "matched" || !match) return;
    const href = `/game/${match.gameRef}`;
    router.prefetch(href);
    if (reported.current.match !== match.gameRef) {
      reported.current.match = match.gameRef;
      const join = modelRef.current.join;
      trackQueue("match_found_viewed", {
        wait_ms: Math.min(86_400_000, Math.max(0, join ? match.serverNow - join.joinedAt : 0)),
        rated: match.rated,
        pool: groupOfPreset(match.preset),
        rating_gap: Math.min(4_000, Math.abs(match.opponent.rating - (join?.rating.value ?? rating))),
      });
    }
    const t = setTimeout(() => {
      if (claimGameOpen(opened, match.gameRef)) router.replace(href);
    }, matchRemainingMs(match, Date.now()) + READY_NAVIGATE_MS);
    return () => clearTimeout(t);
  }, [enabled, model.state, match, router, rating]);

  // Play Against Bot: the same position, the nearest ladder step, the same clock (§8.11). Once per entry into
  // `creating` (Try Again after a failure enters it again).
  const mutateBot = createBot.mutate;
  const botStarted = useRef(false);
  useEffect(() => {
    if (model.state !== "creating") botStarted.current = false;
    if (!enabled || model.state !== "creating" || botStarted.current) return;
    botStarted.current = true;
    const m = modelRef.current;
    const slug = m.join ? (m.join.preview?.slug ?? null) : params.pos === "legend" ? (preview?.slug ?? null) : null;
    const target = fallbackTarget({ params, rating: m.join?.rating.value ?? rating, legendSlug: slug });
    trackQueue("queue_fallback_bot", { pool: m.join?.pool ?? groupOfPreset(params.tc), position_mode: slug ? "legend" : "start", bot_elo: target.bot.botElo });
    if (target.kind === "navigate") {
      router.replace(target.href);
      return;
    }
    const body = target.body;
    mutateBot(body, {
      onSuccess: (game) => router.replace(`/game/${game.ref}`),
      onError: (err) =>
        dispatch({
          type: "bot_failed",
          detail: err instanceof ApiError ? `${err.status}:${err.code}` : "client",
          ...(err instanceof ApiError && err.code === "rate_limited" ? { retryAt: Date.now() + (err.retryAfterSec ?? 60) * 1000 } : {}),
        }),
    });
  }, [enabled, model.state, mutateBot, params, preview, rating, router]);

  const cancel = () => {
    const m = modelRef.current;
    const s = m.state;
    if (s === "searching" || s === "widened" || s === "timeout" || s === "error") {
      trackQueue("queue_cancelled", { elapsed_ms: m.join ? Math.min(86_400_000, elapsedMs(m.join, Date.now())) : 0, state: s });
    }
    dispatch({ type: "cancel" });
  };

  const goToBoard = () => {
    const m = modelRef.current.match;
    if (!m) return;
    const remaining = matchRemainingMs(m, Date.now());
    if (!claimGameOpen(opened, m.gameRef)) return;
    if (remaining > 0) trackQueue("match_go_clicked_early", { remaining_ms: remaining });
    router.replace(`/game/${m.gameRef}`);
  };

  return {
    model,
    cancel,
    retry: () => dispatch({ type: "retry" }),
    playBot: () => dispatch({ type: "bot_start" }),
    goToBoard,
  };
}
