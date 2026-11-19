// Domain `coach`: AI coach context, threads, messages and suggestions (P7, phase-07 plan §5.1, D20).
//
// D20: the context key carries no ply. `context({scope:"game", gameRef})` holds the thread, page 0, quota, game and
// analysis status for every ply of that game; the per-ply view (`PlyView`) is an RSC prop, never a query, so hovering
// three key moments prefetches one CO-1, not three.

/** The two coach contexts: one per game (game threads) and the member's general thread. */
export type CoachContextKeyInput = { scope: "game"; gameRef: string } | { scope: "general" };

export const coachKeys = {
  coach: {
    all: () => ["coach"] as const,
    /** Prefix of every context (SSE `quota` → `setQueriesData({ queryKey: contexts() }, patchQuota)`). */
    contexts: () => ["coach", "context"] as const,
    /** CO-1 GET /api/coach/context: `["coach","context","game",gameRef]` or `["coach","context","general"]`. */
    context: (input: CoachContextKeyInput) =>
      input.scope === "game"
        ? (["coach", "context", "game", input.gameRef] as const)
        : (["coach", "context", "general"] as const),
    /** CO-2 GET /api/coach/threads/{ref}/messages (infinite; page 0 seeded from the context). */
    thread: (threadRef: string) => ["coach", "thread", threadRef] as const,
    /** CO-5 GET /api/coach/messages/{ref}: recovery after a dropped stream only. */
    message: (ref: string) => ["coach", "message", ref] as const,
    /** CO-8 GET /api/coach/suggestions?scope=general (palette Ask chips). */
    suggestions: (scope: "general") => ["coach", "suggestions", scope] as const,
  },
};
