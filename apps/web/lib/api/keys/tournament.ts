// Domain `tournaments` (P12, phase-12 plan §5.1). Public reads are keyed by slug only (the same bytes for every viewer);
// the viewer-scoped keys (`mine`, `me`, `resultsMe`) carry no user id (the cache is per tab and cleared on sign-out).
export const tournamentKeys = {
  tournaments: {
    all: () => ["tournaments"] as const,
    /** TOU-1, one tab (page 1 carries `counts`). */
    list: (tab: "live" | "upcoming" | "finished") => ["tournaments", "list", tab] as const,
    /** TOU-13: my registrations (merged into the list rows by slug, D12-8). */
    mine: () => ["tournaments", "mine"] as const,
    /** TOU-2: the snapshot. */
    detail: (slug: string) => ["tournaments", slug] as const,
    /** TOU-7: my state in one tournament. */
    me: (slug: string) => ["tournaments", slug, "me"] as const,
    /** TOU-6, infinite (rank cursor), patched by `tournament:standings_delta` (features/tournaments/standings.ts). */
    standings: (slug: string) => ["tournaments", slug, "standings"] as const,
    /** TOU-3, infinite; `q = ""` is the lobby list patched by `player_joined` / `player_left`. */
    participants: (slug: string, q: string) => ["tournaments", slug, "participants", q] as const,
    /** TOU-11: the frozen results (immutable after finalize). */
    results: (slug: string) => ["tournaments", slug, "results"] as const,
    /** TOU-11m: my part of the results. */
    resultsMe: (slug: string) => ["tournaments", slug, "results", "me"] as const,
    /** TOU-12: the invite preview by code (and the optional inviter tag). */
    invite: (code: string, tag: string | null) => ["tournaments", "invite", code, tag] as const,
  },
};
