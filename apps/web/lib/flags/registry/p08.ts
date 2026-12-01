// Phase 8 feature flags (phase-08 plan §7.8; IC §0.7). Client-safe data: no imports, no env reads.
//
// `learn-v3` gates every member Learn surface: `/play/legend/*` and `/learn/lessons/*` (404 when off), the `LEGEND_BOT`
// create path (P2's `400 validation_failed {reason: "mode_not_available"}` while off), the `LRN-*` routes (404), every
// lights-up slot (Train hub rows, plan step, summary and bank cards, Home, onboarding Done, Compare, ⌘K slug routes)
// and the `OPENINGS` session kind (M8b two-release rule). A PostHog flag of the same key turns it on per user on dev
// (the owner and the E2E pool); e2e turns it on with FLAGS_OVERRIDE (`learn-v3:on`, playwright.config.ts withP4Flags)
// and the flags-off project keeps it off.
// The public Learn pages cannot read a per-user flag (they are static): their switch is the build/start env
// `LEARN_PUBLIC_V3` (IC §0.6). Flags never gate authorisation: every route still checks membership and ownership.

export const P08_FLAGS = {
  "learn-v3": { default: { dev: false, test: false, production: false, local: false } },
} as const;
