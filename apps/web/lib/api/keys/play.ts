// Play hub domains (phase-09 plan §5.2). Challenges live under `games` (game.ts `qk.games.challenge(code)`, CHL-2);
// the live game, the queue state and clocks are never in the query cache (the queue lives in `useQueue`'s reducer).
export const playKeys = {
  /** ME-3a `GET /api/me/preferences` (stale 5 min; a `prefs:updated` with a higher version refetches it). */
  prefs: () => ["prefs"] as const,
  /** SP-2 `GET /api/shared-positions/{code}` (stale 5 min, no refetch on focus). */
  shares: {
    all: () => ["shares"] as const,
    detail: (code: string) => ["shares", code] as const,
  },
};
