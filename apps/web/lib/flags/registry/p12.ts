// Phase 12 feature flags (phase-12 plan §7.10, §4.0; build plan rule 3; interface check D-A, D-B). Client-safe data:
// no imports, no env reads.
//
// Both need a PostHog flag of the same key. On dev they are turned on per user in PostHog (the owner, the E2E members
// and the leased `p12-admin` persona) once stage B has deployed the P12 socket server (TOURNAMENT_ENGINE=on) and run
// the M12 migrations; e2e runs turn them on with FLAGS_OVERRIDE (`tournaments-v3:on,admin-v3:on`, playwright.config.ts
// `withP4Flags`) and the flags-off project turns them off. Flags never gate authorisation: every route still checks
// the session, membership, host and the DB admin role.

export const P12_FLAGS = {
  /**
   * The v3 tournaments: `/tournaments` (the v3 list, public to signed-out visitors and lapsed members, D12-9), `/t/[slug]`
   * (lobby and live arena), `/t/[slug]/join`, `/t/[slug]/results`, the page-level redirects of the legacy
   * `/tournament/[ref]` and `/join-tournament/[code]` pages to them, the game screen's tournament strip and game-over
   * line, and the "Tournament starting" rows of Settings › Notifications (P10's adapter). Off: today's legacy
   * tournament pages exactly; `/t/*` 404s.
   */
  "tournaments-v3": { default: { dev: false, test: false, production: false, local: false } },
  /**
   * The v3 admin console under `/admin` (own shell and nav, dashboard, positions, legends with portrait upload,
   * tournaments list / create / edit, reports). Off: today's admin pages exactly; the new admin URLs
   * (`/admin/positions`, `/admin/reports`, `/admin/tournaments/new`, `/admin/tournaments/[slug]/edit`) 404.
   */
  "admin-v3": { default: { dev: false, test: false, production: false, local: false } },
} as const;
