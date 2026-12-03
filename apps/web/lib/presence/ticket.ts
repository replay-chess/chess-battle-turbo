// Presence tickets (phase-10 plan D8, §7.4) at the plan's web path (the signer, PLY-7 and the profile RSC). Implemented in
// @repo/domain so the socket server verifies with the same code. Server-only by nature (node:crypto).
export * from "@repo/domain/presence/ticket";
