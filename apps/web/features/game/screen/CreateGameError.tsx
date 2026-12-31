"use client";

// fix-r11 item 3 (staging 380c3cda: Restart did nothing visible when POST /api/games answered 429 rate_limited, bucket
// create-game, after ~22 games in 6 minutes): the refusal of the game screen's last Rematch / Restart create, beside its
// buttons. A 429 shows the standard rate-limit row with the wait (RetryCountdown, "Too many requests. Try again in
// m:ss"); any other refusal one line with what to do. The buttons stay usable: a press after the wait sends again (a
// press during it gets the server's answer again, and the row restarts from it).
import { useEffect, useState } from "react";
import { COUNTDOWN_TICK_MS, formatMmSs } from "@/components/system/countdown";
import { RetryCountdown } from "@/components/system/RetryCountdown";
import { notify } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/errors";
import { useGame } from "./GameContext";

/** The line for a refusal that is not a 429 (exported for the unit test). */
export function createErrorLine(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "offline" || err.code === "network") return "You're offline. The new game didn't start; try again when you're back online.";
    if (err.code === "timeout") return "Starting is taking longer than usual. Try again.";
    if (err.code === "subscription_required") return "A new game needs a membership.";
    if (err.status === 409 && err.details?.reason === "already_in_game") return "Finish your game in progress first.";
  }
  return "The new game didn't start. Try again.";
}

/**
 * The 429 with the wait LEFT since it arrived (fix-r12: a refusal from the game, shown again on the result card after
 * a resign, restarted its full wait there). Null once the wait is over.
 */
export function remainingLimit(err: ApiError, at: number | null | undefined, now: number): ApiError | null {
  const total = err.retryAfterSec ?? 60;
  const left = at == null ? total : total - (now - at) / 1000;
  if (left <= 0) return null;
  if (left === total || at == null) return err;
  // fix-r14 item 3: the card counts to the refusal's own deadline, as the toast does (same seconds, same rounding).
  return new ApiError({ status: err.status, code: err.code, message: err.message, details: err.details, retryAfterSec: Math.ceil(left), retryAt: at + total * 1000, requestId: err.requestId, path: err.path });
}

export function CreateGameError({ style }: { style?: React.CSSProperties }) {
  const err = useGame((g) => g.bot?.createError ?? null);
  const at = useGame((g) => g.bot?.createErrorAt ?? null);
  // The wait left, computed once per refusal and mount (the row counts down from it).
  const limitOf = () => (err instanceof ApiError && err.code === "rate_limited" ? remainingLimit(err, at, Date.now()) : null);
  const [shownFor, setShownFor] = useState<unknown>(err);
  const [current, setCurrent] = useState<ApiError | null>(limitOf);
  if (shownFor !== err) {
    setShownFor(err);
    setCurrent(limitOf());
  }
  if (!err) return null;
  if (err instanceof ApiError && err.code === "rate_limited") {
    if (!current) return null;
    return <RetryCountdown error={current} routeId="games.create" data-testid="create-game-429" className="g-create-err" />;
  }
  return (
    <p role="alert" className="g-soft" style={{ margin: 0, fontSize: "0.8125rem", ...style }} data-testid="create-game-error">
      {createErrorLine(err)}
    </p>
  );
}

/** The refusal as one sentence with the wait (a toast where there is no room for the row: the phone's action bar). */
export function createErrorToast(err: unknown, at?: number | null, now: number = Date.now()): string {
  if (err instanceof ApiError && err.code === "rate_limited") {
    const left = remainingLimit(err, at, now);
    return left ? `Too many requests. Try again in ${formatMmSs(left.retryAfterSec ?? 60)}.` : "You can start a new game again.";
  }
  return createErrorLine(err);
}

/**
 * fix-r13 item 4d (staging 6707e9a3: the in-game toast and the result card's countdown differed by ~8 s for the same
 * refusal): the toast's wait ticks, from the same instant as the card's (the refusal's arrival + Retry-After), instead
 * of the number it was shown with for its whole 8 s.
 */
function LiveRefusal({ err, at }: { err: unknown; at: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // fix-r14 item 3: the card's tick (COUNTDOWN_TICK_MS), so both change within the same quarter second.
    const id = setInterval(() => setNow(Date.now()), COUNTDOWN_TICK_MS);
    return () => clearInterval(id);
  }, []);
  return <span data-testid="create-game-toast-text">{createErrorToast(err, at, now)}</span>;
}

/** The same refusal as a toast, once per refusal (a legend game in progress). */
export function useCreateGameErrorToast(enabled: boolean): void {
  const err = useGame((g) => g.bot?.createError ?? null);
  const at = useGame((g) => g.bot?.createErrorAt ?? null);
  useEffect(() => {
    if (!enabled || !err) return;
    notify.error(<LiveRefusal err={err} at={at} />, { id: "create-game-error" });
  }, [enabled, err, at]);
}
