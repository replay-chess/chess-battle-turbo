// fix-r7 (staging run 9: after grading a puzzle 1695 → 1711, a client navigation to /train/weakness read "Kingside
// attack puzzles at 1695" until a hard reload). The profile's first paint can come from a payload the server rendered
// BEFORE the grade landed: a navigation started while the attempt was in flight, or Back/Forward, which replays the
// router's cached RSC (with its dehydrated query, "fresh" for the profile's 10 min stale time). The grade's own answer
// already told this tab the new rating, so the tab remembers it (read-your-writes) and:
//   - a profile payload OLDER than that answer shows the answered rating (and its week plan's "… puzzles at N"),
//   - and is stale, so the query refetches it at once (the server's own payload then wins).
// Per tab and per member; forgotten after the profile's stale time.
import type { WeaknessPayload } from "@repo/contracts/http/weakness";

/** As long as a settled profile payload stays fresh (WEAKNESS_STALE_MS): an older payload is refetched anyway. */
export const RATING_ECHO_MS = 10 * 60_000;

type Echo = { userRef: string | null; value: number; at: number };
let echo: Echo | null = null;
let version = 0;
const listeners = new Set<() => void>();

/** An attempts batch answered `value` as the member's puzzle rating (client clock `at`): noted as the answer arrives. */
export function notePuzzleRating(userRef: string | null, value: number, at: number = Date.now()): void {
  echo = { userRef, value: Math.round(value), at };
  version++;
  for (const l of listeners) l();
}

/** useSyncExternalStore: a profile already on screen re-renders when the rating is learnt after it mounted. */
export function subscribeTrainingEcho(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const trainingEchoVersion = () => version;

/** The rating this tab learnt last for `userRef`, while it is recent. */
export function puzzleRatingEcho(userRef: string | null | undefined, now: number = Date.now()): { value: number; at: number } | null {
  if (!echo || now - echo.at >= RATING_ECHO_MS) return null;
  if (userRef !== undefined && echo.userRef !== null && userRef !== null && echo.userRef !== userRef) return null;
  return { value: echo.value, at: echo.at };
}

export function resetTrainingEcho(): void {
  echo = null;
  version++;
}

/** True when a payload last updated at `dataUpdatedAt` predates the rating this tab learnt since. */
export function echoNewerThan(userRef: string | null | undefined, dataUpdatedAt: number, now: number = Date.now()): boolean {
  const e = puzzleRatingEcho(userRef, now);
  return !!e && dataUpdatedAt < e.at;
}

/** The payload with puzzle rating `value`: `rating` and the week plan's "<Theme> puzzles at <rating>" label. */
export function withPuzzleRating(d: WeaknessPayload, value: number): WeaknessPayload {
  if (d.rating === value) return d;
  const old = d.rating;
  const at = old === null ? null : new RegExp(` at ${old}$`);
  return {
    ...d,
    rating: value,
    // (a partial payload in a test cache may have no plan)
    weekPlan: d.weekPlan?.map((r) => (r.kind === "puzzles" && at && at.test(r.label) ? { ...r, label: r.label.replace(at, ` at ${value}`) } : r)),
  };
}

/** What the profile shows: the payload, or, when it predates the rating this tab learnt, the payload with it. */
export function echoedWeakness(d: WeaknessPayload, dataUpdatedAt: number, userRef: string | null | undefined, now: number = Date.now()): WeaknessPayload {
  const e = puzzleRatingEcho(userRef, now);
  return e && dataUpdatedAt < e.at ? withPuzzleRating(d, e.value) : d;
}
