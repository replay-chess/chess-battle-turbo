// What the game screen shows beside the snapshot, read by the page (app/(app)/game/[ref]) and by `GET /api/games/[ref]`
// (native 03 §22.1 #4), so a reload and an app read the same facts:
//   - `ratings`: a finished rated game's rating line (phase-09 plan §4.9, §8.8), stored on game_players;
//   - `pairCapped`: a rated pairing the pair cap made casual says why on both players' screens (fix-r3; fix-r5 F6: also
//     before both players joined, WAITING_FOR_OPPONENT, because a rematch is read the moment it is made);
//   - `positionSlug`: the legend position the game started from (no statement: it is on the game row).
// At most one of the two reads runs, and only for a player of a game where it can say something.
import "server-only";
import type { GameDetailResponse } from "@repo/contracts/http/games";
import type { Viewer } from "@/lib/auth/viewer";
import { getFlags } from "@/lib/flags";
import { rawDb, type SnapshotRead } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { readFinishedRatings } from "./finished-ratings";
import { gamePairCapped } from "./pair-cap.server";

export type GameExtras = Omit<GameDetailResponse, "snapshot">;

export async function readGameExtras(read: Pick<SnapshotRead, "snapshot" | "row">, viewer: Viewer): Promise<GameExtras> {
  const { snapshot } = read;
  const extras: GameExtras = { ratings: null, pairCapped: false, positionSlug: read.row.positionSlug ?? null };
  if (snapshot.you.role !== "player" || !(await getFlags(viewer))["play-hub-v3"]) return extras;
  if (snapshot.rated) {
    return snapshot.status === "COMPLETED" ? { ...extras, ratings: await readFinishedRatings(rawDb(prisma), snapshot.ref) } : extras;
  }
  const human = snapshot.mode === "FRIEND" || snapshot.mode === "ONLINE";
  const open = snapshot.status === "IN_PROGRESS" || snapshot.status === "WAITING_FOR_OPPONENT";
  return human && open ? { ...extras, pairCapped: await gamePairCapped(snapshot.ref) } : extras;
}
