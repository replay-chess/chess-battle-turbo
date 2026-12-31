// @repo/game-core/rating: Glicko-2 parameterised by a config (phase-05 plan §8.7, feasibility #11). `glicko2.ts` holds
// the pure update `glicko2(state, results, cfg)` with no constants inside; `presets.ts` exports the configs (`PUZZLE`
// from P5; P9 adds `GAME` and changes nothing else). The browser imports `@repo/game-core/rating` for the deterministic
// rating preview (D-13), so this module stays dependency-free.
//
// P9 (phase-09 plan 8.5–8.8) adds the helpers around `glicko2()` for game ratings: one rated game (`game.ts`), the
// inactivity inflation, the position handicap, the stakes, the rated-game rules and the display rules.
export { glicko2, GLICKO_SCALE, type GlickoConfig, type GlickoResult, type GlickoState } from "./glicko2";
export * as presets from "./presets";
export { PUZZLE, GAME, type GameRatingExtras } from "./presets";
export * from "./game";
export * from "./inactivity";
export * from "./handicap";
export * from "./stakes";
export * from "./rules";
export * from "./display";
