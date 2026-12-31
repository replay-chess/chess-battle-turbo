// The legacy friend join (`POST /api/chess/join`, play-hub-v3 off) under the one-live-game rule (fix-b, staging M7;
// FIX-3 "a player is never in two live games"). One interactive transaction:
//   1. both players' live-game advisory locks (`liveGameLockSql`: the keys the P9 accept use case and the socket's
//      createMatchedGame take), so a quick match or an accept for either of them cannot commit a second game meanwhile;
//   2. neither may be playing another human game (`readPlayingGames`, `games_open_idx`): the joiner → 409
//      already_in_game + their game; the creator → 409 already_in_game without a ref;
//   3. P2's conditional `joinLiveGame` (exactly one of two concurrent joiners wins).
import type { JoinLiveGameInput, JoinLiveGameResult } from "@repo/db/games";
import { joinLiveGame } from "@repo/db/games";
import { liveGameLockSql } from "@repo/db/live";
import { rawDb, type UnsafeRawClient } from "@/lib/games/snapshot.server";
import { readPlayingGames } from "@/lib/play/live-game";

export type LegacyJoinOutcome =
  | { kind: "joined"; game: JoinLiveGameResult }
  /** Another joiner won (the invite is no longer waiting). */
  | { kind: "taken" }
  /** `who`: the joiner (with their game to return to) or the invite's creator. */
  | { kind: "busy"; who: "me"; gameRef: string }
  | { kind: "busy"; who: "creator" };

type Tx = UnsafeRawClient;
export type LegacyJoinDb = { $transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> };

export async function joinLegacyInvite(
  db: LegacyJoinDb,
  input: { gameId: bigint; creatorId: bigint | null } & Pick<JoinLiveGameInput, "ref" | "me">,
): Promise<LegacyJoinOutcome> {
  return db.$transaction(async (tx) => {
    const sql = rawDb(tx);
    const players = input.creatorId === null ? [input.me.userId] : [input.me.userId, input.creatorId];
    await sql.$executeRaw(liveGameLockSql(players));
    const busy = await readPlayingGames(sql, players, input.gameId);
    const mine = busy.find((b) => b.userId === input.me.userId);
    if (mine) return { kind: "busy", who: "me", gameRef: mine.ref };
    if (busy.length > 0) return { kind: "busy", who: "creator" };
    const game = await joinLiveGame(sql, { ref: input.ref, me: input.me });
    return game ? { kind: "joined", game } : { kind: "taken" };
  });
}
