import "server-only";
// @repo/domain/shares (phase-09 plan §7.1 SP-1…3, §8.10): shared positions at `/s/<code>`, in P3's `shares` table
// (kind POSITION, P3's lower-case codes). Tests import the modules directly (`@repo/domain/shares/<module>`), never this
// guarded entry.
export * from "./createPositionShare";
export * from "./errors";
export { checkShareFen, type FenCheck } from "./fen";
export * from "./getSharePublic";
export * from "./revokeShare";
export * from "./sanitizeNote";
export * from "./shareTitle";
