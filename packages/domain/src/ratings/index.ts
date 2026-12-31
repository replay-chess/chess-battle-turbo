import "server-only";
// @repo/domain/ratings (phase-09 plan 6.6, 7.7, 8.7): game ratings that touch the database. The pure rules (Glicko-2,
// the GAME preset, the seed rule, display) live in @repo/game-core/rating; the finish statement's write is
// @repo/db/live (finish.fragments.p9.ts). Tests import these modules directly (`@repo/domain/ratings/<module>`), never
// this guarded entry.
export * from "./getEffectiveRatings";
export * from "./seedPlayerRatings";
export { seedInputsOf, type SeedInputRow } from "./inputs";
