// @repo/db/tournaments (phase-12 plan §8.5, §7.4): the socket's direct tournament reads and the INT-10 record wire.
// Scoring itself is a clause of the finish statement (`@repo/db/live`, finish.fragments.p12.ts); every other
// tournament write (join, pairing, start, delay, cancel, finalize) is the web's (D12-4).
export * from "./loadParticipants";
export * from "./wire";
