// Phase 10 feature flags (phase-10 plan §7.11; build plan §A rule 4). Client-safe data: no imports, no env reads.
//
// The flag needs a PostHog flag of the same key. On dev `account-v3` is turned on per user in PostHog (the owner, the
// E2E users A–P and the pool users) once stage B has deployed the P10 socket server and worker; e2e runs turn it on
// with FLAGS_OVERRIDE ("account-v3:on", playwright.config.ts `withP4Flags`). Flags never gate authorisation: every
// route still checks the session, membership and ownership.

export const P10_FLAGS = {
  /**
   * The Phase 10 account area: `/@{username}` (rewritten to `/u/…` signed in, `/p/…` signed out), the new profile,
   * `/profile/edit`, the settings shell and its sections, Notifications and the pre-permission prompt, the membership
   * page and its modals, Settings › Account (username, export, deletion), the in-game "Board settings" item, the nav
   * Settings/Membership links and every P10 job producer (checked per user). Off: today's routes, nav, profile and
   * membership UI exactly; `/@x` and `/u/x` 404; no P10 job is enqueued.
   */
  "account-v3": { default: { dev: false, test: false, production: false, local: false } },
} as const;
