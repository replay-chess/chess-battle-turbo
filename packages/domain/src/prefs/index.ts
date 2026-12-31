import "server-only";
// @repo/domain/prefs (phase-09 plan §5.3, §5.4, §7.1 ME-3a/b): the synced preferences in `user_settings`. Readers: the
// ME-3 route and the hub's first paint (WEB/lib/data/prefs.ts). Tests import these modules directly
// (`@repo/domain/prefs/<module>`), never this guarded entry.
export * from "./getPreferences";
export * from "./patchPreferences";
export * from "./deriveColumns";
