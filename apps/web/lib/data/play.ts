// The Play DAL for server components (phase-09 plan §5.3: the hub `/play`, the queue `/play/online`, the accept page).
// Server-only, React cache() per request, never the Data Cache (the answer changes the moment a game starts or ends).
import "server-only";
import { cache } from "react";
import type { Viewer } from "@/lib/auth/viewer";
import { requestNow } from "@/lib/api/now";
import { rawDb } from "@/lib/games/snapshot.server";
import { readLiveGameFor, type LiveGame } from "@/lib/play/live-game";
import { prisma } from "@/lib/prisma";

export type { LiveGame };

/** The viewer's newest live human game (ONLINE, FRIEND, TOURNAMENT), or null (`games_open_idx`). */
export const getLiveGameFor = cache(
  async (viewer: Pick<Viewer, "id">): Promise<LiveGame | null> =>
    readLiveGameFor(rawDb(prisma), viewer.id, await requestNow()),
);
