// Phase 9 feature flags (phase-09 plan §7.9; interface check §0.3, §0.11). Client-safe data: no imports, no env reads.
//
// Each flag needs a PostHog flag of the same key. On dev `play-hub-v3` is turned on per user in PostHog (the owner and
// the E2E users A–P and R) once stage B has deployed the P9 socket server; e2e runs turn it on with FLAGS_OVERRIDE
// ("play-hub-v3:on"). Flags never gate authorisation: every route still checks membership and ownership.

export const P09_FLAGS = {
  /**
   * The v3 Play hub (`/play`, `/play/online`, `/play/friend/*`), the v3 accept page for 8-character challenge codes,
   * `/s/*` for signed-in viewers (404 off), the Home and game-over link targets, the Share Position menu items, the
   * shell/Home rating source and the hub's shortcuts. Off: the legacy pages and today's behaviour, exactly (the
   * socket token carries no `r` claim, so a P2 socket server keeps accepting it). Ratings are written regardless of
   * the flag: only v3-created games carry `rated = true`.
   */
  "play-hub-v3": { default: { dev: false, test: false, production: false, local: false } },
  /**
   * The Online tab's "Legend Position" (owner decision D21; the feasibility critique's launch configuration). Off: the
   * tab hides it, the hub forces `pos=start`, and the copy reads "Everyone starts from the standard position for
   * now." The socket still accepts `position: "legend"` (old URLs keep working). Default on in every environment; it
   * only matters where `play-hub-v3` is on.
   */
  "online-legend-pool": { default: { dev: true, test: true, production: true, local: true } },
} as const;
