// The rating changes of finished live games, as `game:result.ratings` brought them (phase-09 plan 4.9, 7.3): the
// result card's rating line reads them. The game reducer keeps no `game:result` state (the event carries no game-state
// change), so the live controller records the frame here as it arrives, before the card has mounted. Per tab, a few
// games at most (a rematch chain); a reload forgets them, like the rest of the finish's one-off frames.
import { useSyncExternalStore } from "react";
import type { RatingChange, Side } from "@repo/game-core/machine/types";

export type RatingPair = Readonly<Record<Side, RatingChange>>;

const MAX_GAMES = 8;
const byRef = new Map<string, RatingPair>();
const listeners = new Set<() => void>();

const isChange = (v: unknown): v is RatingChange => {
  const r = v as Partial<RatingChange> | null;
  return (
    !!r &&
    (r.pool === "bullet" || r.pool === "blitz" || r.pool === "rapid") &&
    Number.isInteger(r.before) &&
    Number.isInteger(r.after) &&
    Number.isInteger(r.delta) &&
    typeof r.provisional === "boolean"
  );
};

/** Records a `game:result` frame's ratings (null on casual games: nothing to record). True when it recorded some. */
export function recordRatingResult(ref: string, ratings: unknown): boolean {
  const pair = ratings as { w?: unknown; b?: unknown } | null | undefined;
  if (!pair || !isChange(pair.w) || !isChange(pair.b)) return false;
  byRef.delete(ref);
  byRef.set(ref, { w: pair.w, b: pair.b });
  while (byRef.size > MAX_GAMES) byRef.delete(byRef.keys().next().value as string);
  for (const l of listeners) l();
  return true;
}

export function ratingResultOf(ref: string): RatingPair | null {
  return byRef.get(ref) ?? null;
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** The viewer's rating change for a finished game, or null (casual, bot, spectator, or not received in this tab). */
export function useRatingResult(ref: string, side: Side | null): RatingChange | null {
  const pair = useSyncExternalStore(
    subscribe,
    () => ratingResultOf(ref),
    () => null,
  );
  return pair && side ? pair[side] : null;
}

/** Tests only. */
export function clearRatingResults(): void {
  byRef.clear();
  for (const l of listeners) l();
}
