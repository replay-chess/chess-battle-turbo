// OG-2's response (`/og/position/<code>?v=<imageVersion>`, phase-09 plan §7.1, §9.3, §11.2), testable without Next's
// data cache or the Vercel runtime: the route passes its tagged loader in. A route file may export only its handlers.
//
// - A live share → a 1200×630 card: the board from the share's FEN (the side to move at the bottom), the title, the
//   subtitle and tags, the sanitised note (plain text, already ≤ 140), "Shared position" and the domain. Never the
//   source game, its opponent or its moves (the projection does not carry them).
//   Browser 5 minutes (`max-age=300`), CDN a year under `share:<code>`; Stop Sharing deletes the CDN copy, so a revoked
//   share's image is never served again, and the browser copy lives 5 minutes at most (AP-05).
// - Unknown, revoked or malformed → the generic Replay Chess card, 60 s everywhere: never the old board or the note.
// - Piece images are fetched by satori from the configured site origin (`siteOrigin()`), never from the request's Host.
import { ImageResponse } from "next/og";
import { addCacheTag } from "@vercel/functions";
import { shareCacheTag } from "@repo/contracts/http/share";
import type { SharePublic } from "@repo/contracts/http/position-share";
import { genericCard, shareCard, type ShareCardInput } from "@/lib/og/cards";
import { OG_HEIGHT, OG_WIDTH, SHARE_FALLBACK_CARD } from "@/lib/og/theme";
import { siteOrigin } from "@/lib/routes";
import type { SharePublicRead } from "@repo/domain/shares/getSharePublic";

/** Browser TTL of a live share's image (OG-2): a CDN purge cannot reach browsers, so it stays short. */
export const POSITION_IMAGE_MAX_AGE_SEC = 300;
/** CDN TTL of a live share's image: until Stop Sharing deletes it by tag. */
export const POSITION_IMAGE_CDN_SEC = 31_536_000;
/** TTL of the generic card answered for an unknown or revoked share. */
export const POSITION_IMAGE_GONE_SEC = 60;

export type PositionImageDeps = {
  load(code: string): Promise<SharePublicRead>;
  /** `addCacheTag` of @vercel/functions (the default). */
  addTag?: (tag: string) => unknown;
};

const SHARE_CODE_RE = /^[0-9a-hjkmnp-tv-z]{8}$/;

export function positionImageHeaders(state: "live" | "gone", code: string): Record<string, string> {
  return state === "live"
    ? {
        "Cache-Control": `public, max-age=${POSITION_IMAGE_MAX_AGE_SEC}`,
        "Vercel-CDN-Cache-Control": `public, s-maxage=${POSITION_IMAGE_CDN_SEC}`,
        "Vercel-Cache-Tag": shareCacheTag(code),
      }
    : {
        "Cache-Control": `public, max-age=${POSITION_IMAGE_GONE_SEC}`,
        "Vercel-CDN-Cache-Control": `public, s-maxage=${POSITION_IMAGE_GONE_SEC}`,
      };
}

const TAG_WORDS: Record<string, string> = { w: "White to move", b: "Black to move" };

/** The card's text: title, the subtitle and themes as one meta line, the note as the caption. */
export function positionCardInput(share: SharePublic): ShareCardInput {
  const meta = [share.subtitle ?? TAG_WORDS[share.sideToMove]!, ...share.themes.map((t) => t.charAt(0).toUpperCase() + t.slice(1))]
    .filter(Boolean)
    .join(" · ");
  return {
    title: share.title ?? "A shared chess position",
    meta,
    accuracy: null,
    caption: share.note ? `“${share.note}”` : "Play it out against a friend or the engine.",
    board: { fen: share.fen, orientation: share.sideToMove, last: null, arrow: null, badge: null },
    label: share.sharer ? `Shared by ${share.sharer.displayName}` : "Shared position",
  };
}

/** Tags the response for the Vercel CDN, best-effort (P3's og-addcachetag-void rule: the runtime may return undefined). */
async function tagForCdn(tag: string, add: (tag: string) => unknown = addCacheTag): Promise<void> {
  try {
    await add(tag);
  } catch {
    // The header still tags the response.
  }
}

export async function positionImageResponse(rawCode: string, deps: PositionImageDeps): Promise<Response> {
  const code = rawCode.toLowerCase();
  const size = { width: OG_WIDTH, height: OG_HEIGHT };
  const read = SHARE_CODE_RE.test(code) ? await deps.load(code) : ({ state: "unknown" } as const);
  if (read.state !== "live") {
    return new ImageResponse(genericCard(SHARE_FALLBACK_CARD), { ...size, headers: positionImageHeaders("gone", code) });
  }
  await tagForCdn(shareCacheTag(code), deps.addTag);
  return new ImageResponse(shareCard(positionCardInput(read.share), siteOrigin()), { ...size, headers: positionImageHeaders("live", code) });
}
