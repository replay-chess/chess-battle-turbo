// Shared positions for pages (phase-09 plan §5.3 row `/s/[code]`, §7.1 OG-2, §9.3). Server-only.
//
// loadSharePublic(code): the ONE tagged loader the page, its metadata and OG-2 read (`share:<code>`, data cache 1 day,
// React cache() per request; SP-2 is cached by the CDN under the same tag). The viewer-specific bits (owner, member,
// signed in) are computed by the caller from the session, outside the cache (§9.3 "Never cached anywhere: any
// per-viewer projection"). Writes, the purge and the test seams are the API side: `./shares.api.ts`.
import "server-only";
import { cache } from "react";
import { POSITION_SHARE_CDN_SWR_SEC } from "@repo/contracts/http/play-paths";
import { shareCacheTag } from "@repo/contracts/http/share";
import { getSharePublic, type SharePublicRead } from "@repo/domain/shares/getSharePublic";
import { cachedData } from "@/lib/api/context";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export type { SharePublicRead };

/** The public projection by code through the tagged data cache (1 day; purged on revoke). */
export const loadSharePublic = cache(
  (code: string): Promise<SharePublicRead> =>
    cachedData(() => getSharePublic(rawDb(prisma), code), ["position-share", code], {
      tags: [shareCacheTag(code)],
      revalidate: POSITION_SHARE_CDN_SWR_SEC,
    })(),
);
