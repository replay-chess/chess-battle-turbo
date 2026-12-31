// The preferences DAL for server components (phase-09 plan §5.3 hub row: `getPlayPrefs(viewer)`, `user_settings` PK,
// zod defaults when no row). Server-only, React cache() per request (a hub render and its metadata share one read),
// never the Data Cache: another device's PATCH must show on the next load. The same use case backs ME-3a
// (`@repo/domain/prefs`), so the RSC props and the API body are the same document.
import "server-only";
import { cache } from "react";
import type { PlayPrefs, PrefsData } from "@repo/contracts/http/preferences";
import { getPreferences } from "@repo/domain/prefs";
import type { Viewer } from "@/lib/auth/viewer";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

/** What the hub seeds its local-first store with (WEB/lib/prefs/store.ts `PrefsSeed`). */
export type PlayPrefsInitial = {
  play: PlayPrefs;
  /** `user_settings."prefsVersion"`; 0 without a row. */
  version: number;
  updatedAt: string | null;
};

/** The viewer's whole synced document (ME-3a's body): one statement on `user_settings_pkey`. */
export const getPrefs = cache(async (viewer: Pick<Viewer, "id">): Promise<PrefsData> => getPreferences(rawDb(prisma), viewer.id));

/** The hub's remembered choices (`prefs.play`) with the version the client store compares against. */
export const getPlayPrefs = cache(async (viewer: Pick<Viewer, "id">): Promise<PlayPrefsInitial> => {
  const data = await getPrefs(viewer);
  return { play: data.prefs.play, version: data.version, updatedAt: data.updatedAt };
});
