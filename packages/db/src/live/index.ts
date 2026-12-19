// @repo/db/live: the socket server's live-game store (phase-02 plan 6.6, B4). The INT-* internal web routes of
// api-design became these in-process functions. Each is ONE statement (≈ 220 ms per round trip from Mumbai), and
// each is idempotent, so `withTransientRetry` may run it twice after a Neon suspend. P9 adds createMatchedGame (the
// quick-match insert) and the finish statement's rating fragment (finish.fragments.p9.ts). P12 adds the arena scoring
// clause (finish.fragments.p12.ts; read its block with tournamentScoreOf()).
export * from "./types";
export * from "./errors";
export * from "./loadLiveGame";
export * from "./checkpoint";
export * from "./finish";
export * from "./finish.fragments.p3";
export * from "./finish.fragments.p9";
export * from "./finish.fragments.p12";
export * from "./abort";
export * from "./createRematch";
export * from "./createMatchedGame";
export * from "./restoreList";
export * from "./staleSweep";
