import "server-only";
// @repo/domain/play (phase-09 plan §8.9, §7.1 CHL-1…5): friend challenges. Each use case takes a `db` (or a
// transaction runner for the accept) and the web's adapters as `deps` (the P8 position source, P1's entitlement rule,
// the app origin); refusals are ChallengeError with the contract's code and details. Tests import these modules
// directly (`@repo/domain/play/<module>`), never this guarded entry.
export * from "./errors";
export * from "./challengeState";
export * from "./getChallengePublic";
export * from "./createChallenge";
export * from "./acceptChallenge";
export * from "./declineChallenge";
export * from "./cancelChallenge";
