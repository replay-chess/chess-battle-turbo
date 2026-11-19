// `review:text_ready` → the review caches (phase-07 plan §4.5, §5.6, §7.9, D25 a). The worker's REVIEW_TEXT job
// emits it after its commit, on the member's user room: the verified LLM text (or the template fallback) of one game
// side is in `player_reviews.content`. The review screen and P2's game-over card mount `useReviewTextEvents(gameRef)`:
//
//   - the frame for that game invalidates A1 (`qk.review.detail(ref)`) and A2 (`qk.review.status(ref)`): one refetch
//     each while they are on screen, and the text swaps in place (150 ms fade; the VERIFIED tag when every sentence of
//     a block passed the verifier);
//   - `hold: true` (narration playing on the review) keeps the frame and invalidates when the hold ends, so the spoken
//     text never changes under the voice;
//   - while the screen shows "THE COACH IS WRITING…" (`queued`), two delayed refetches at +8 s and +20 s cover a missed
//     frame (socket down or reconnecting), in a visible tab only, then it stops;
//   - a reconnect that may have missed user-room frames (`session:hello` resync) refetches once while queued.
// The pure parts are exported for coach.test.ts.
import { useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { ReviewTextReadyEvent } from "@repo/contracts/socket/user";
import { qk } from "@/lib/api/keys";
import { getRealtime } from "../connection";
import { loadFrameValidator } from "../validate.dev";

export const REVIEW_TEXT_EVENT = "review:text_ready" as const;
/** The fallback refetches while the text is being written (§5.6), in ms after the screen showed "writing…". */
export const TEXT_FALLBACK_REFETCH_MS: readonly number[] = [8_000, 20_000];

/** True when a frame is about `gameRef` (the room is the member's, so any game of theirs can arrive). */
export function isTextReadyFor(frame: unknown, gameRef: string): frame is ReviewTextReadyEvent {
  return !!frame && typeof frame === "object" && (frame as { gameRef?: unknown }).gameRef === gameRef;
}

/** Marks the game's review payload and status stale; refetches the ones on screen. Returns the keys it touched. */
export function applyReviewTextReady(qc: QueryClient, gameRef: string): readonly (readonly unknown[])[] {
  const keys = [qk.review.detail(gameRef), qk.review.status(gameRef)] as const;
  for (const queryKey of keys) void qc.invalidateQueries({ queryKey, exact: true, refetchType: "active" });
  return keys;
}

function visible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

export type ReviewTextOptions = {
  /** Off: no listener and no timers (flag off, a demo, analysis not done). */
  enabled?: boolean;
  /** "THE COACH IS WRITING…" is on screen: the fallback refetches run. */
  queued?: boolean;
  /** Narration is playing: a frame waits until it is false. */
  hold?: boolean;
};

/** Listens to `review:text_ready` for one game while mounted. */
export function useReviewTextEvents(gameRef: string, options: ReviewTextOptions = {}): void {
  const qc = useQueryClient();
  const enabled = options.enabled ?? true;
  const queued = options.queued ?? false;
  const hold = options.hold ?? false;
  const holdRef = useRef(hold);
  const pending = useRef(false);

  useEffect(() => {
    holdRef.current = hold;
    if (!hold && pending.current) {
      pending.current = false;
      applyReviewTextReady(qc, gameRef);
    }
  }, [hold, qc, gameRef]);

  useEffect(() => {
    const rt = getRealtime();
    if (!rt || !enabled) return;
    const release = rt.acquire("review");
    const off = rt.on<unknown>(REVIEW_TEXT_EVENT, (frame) => {
      if (!isTextReadyFor(frame, gameRef)) return;
      if (process.env.NODE_ENV !== "production") void loadFrameValidator().then((v) => v?.(REVIEW_TEXT_EVENT, frame));
      if (holdRef.current) {
        pending.current = true;
        return;
      }
      applyReviewTextReady(qc, gameRef);
    });
    const offHello = rt.onHello((_hello, resync) => {
      if (resync && queued && !holdRef.current) applyReviewTextReady(qc, gameRef);
    });
    return () => {
      off();
      offHello();
      release();
    };
  }, [qc, gameRef, enabled, queued]);

  useEffect(() => {
    if (!enabled || !queued) return;
    const timers = TEXT_FALLBACK_REFETCH_MS.map((ms) =>
      setTimeout(() => {
        if (visible() && !holdRef.current) applyReviewTextReady(qc, gameRef);
      }, ms),
    );
    return () => timers.forEach(clearTimeout);
  }, [qc, gameRef, enabled, queued]);
}
