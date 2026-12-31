// @repo/domain (phase-09 plan §8, WP-A): use cases that touch the database, shared by the web's route handlers, pages and
// scripts. Each takes a `db` or `tx` (no global client) and calls the pure rules of @repo/game-core. Consumers import an
// area entry (`@repo/domain/play`, `/ratings`, `/shares`, `/prefs`; package.json `exports`), each guarded by
// `import "server-only"`. This root module exports nothing: there is no barrel across areas.
export {};
