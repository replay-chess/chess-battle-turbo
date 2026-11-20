// @repo/db/json: the JSON column registry (data-model §2.6). One file per JSON column shape.
export * from "./game-meta";
// M3 (P3, phase-03 plan 6.6): player_reviews.content/progress and game_analyses.lines, legend_comparisons.facts,
// shares.snapshot.
export * from "./review";
export * from "./legend";
export * from "./share";
// M4 (P4, phase-04 plan 6.4): linked_accounts.ratings / "lastError", import_runs.error, import_cursors.archives, and
// the P4 job payloads (re-exported from @repo/contracts/internal/jobs).
export * from "./ratings";
export * from "./import-error";
export * from "./import-cursor";
export * from "./jobs";
// M5 (P5, phase-05 plan 6.3): training_days.plan, training_sessions.items, mistakes.texts (P7) and the EXTRACT_MISTAKES
// job payload (re-exported from @repo/contracts/internal/jobs).
export * from "./training";
// M6 (P6, phase-06 plan 6.3): weakness_snapshots.metrics.
export * from "./weakness";
// M11 (P11, phase-11 plan 6.1): the stored consent choice (user_settings.consent, P9's column) and
// support_requests.context.
export * from "./consent";
export * from "./contact-context";
