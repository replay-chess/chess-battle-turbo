// OG-1's response (`/og/challenge/<code>`, phase-09 plan §7.1, §4.6, §11.3), testable without Next's data cache or
// the Vercel runtime (the route passes its tagged loader in; a route file may export only its handlers).
//
// - A known code → the 1200 × 630 card: the start position from the invitee's side, "{name} challenges you",
//   "Blitz 5+3 · rated", the position and colour line. Text only (React escapes it; lengths are capped by the DTO).
//   The image never changes after creation: browsers keep it a day, the Vercel CDN a year under the tags
//   `challenge:<code>` and `user:<creatorRef>` (P10 purges the user tag on a rename or deletion).
// - Unknown or malformed → the generic Replay Chess card, `max-age=60`, untagged: never someone's name.
// - Piece images are fetched by satori from the configured site origin (`siteOrigin()`), never from the request's Host.
import { ImageResponse } from "next/og";
import { addCacheTag } from "@vercel/functions";
import { challengeCacheTag } from "@repo/contracts/http/play-paths";
import { ROOM } from "@repo/contracts/socket/rooms";
import type { ChallengeRecord } from "@repo/domain/play/getChallengePublic";
import { acceptBody, challengesYou, inviteeSide, tcTitle } from "@/features/play/challenge/challenge-copy";
import { cacheTagHeader } from "@/lib/api/cache";
import { genericCard, shareCard } from "@/lib/og/cards";
import { OG_HEIGHT, OG_WIDTH, SHARE_FALLBACK_CARD } from "@/lib/og/theme";
import { siteOrigin } from "@/lib/routes";

export const CHALLENGE_IMAGE_BROWSER_SEC = 86_400;
export const CHALLENGE_IMAGE_CDN_SEC = 31_536_000;
export const CHALLENGE_IMAGE_FALLBACK_SEC = 60;

export type ChallengeImageDeps = {
  load(code: string): Promise<ChallengeRecord | null>;
  /** `addCacheTag` of @vercel/functions (the default). */
  addTag?: (tag: string) => unknown;
};

const CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/**
 * `user:<ref>`: the per-user CDN tag P10 purges on a rename or an account deletion (plan §7.1 OG-1). It is spelled like
 * the user's socket room key, so it is built by the same helper (one spelling of "user:<ref>" in the codebase).
 */
export const userCacheTag = (ref: string): string => ROOM.user(ref);

export function challengeImageHeaders(code: string, creatorRef: string): Record<string, string> {
  return {
    "Cache-Control": `public, max-age=${CHALLENGE_IMAGE_BROWSER_SEC}`,
    "Vercel-CDN-Cache-Control": `public, s-maxage=${CHALLENGE_IMAGE_CDN_SEC}`,
    "Vercel-Cache-Tag": cacheTagHeader([challengeCacheTag(code), userCacheTag(creatorRef)]),
  };
}

async function tag(tagValue: string, add: (tag: string) => unknown): Promise<void> {
  try {
    await add(tagValue);
  } catch {
    // The header tags the response anyway (a no-op off Vercel).
  }
}

export async function challengeImageResponse(segment: string, deps: ChallengeImageDeps): Promise<Response> {
  const size = { width: OG_WIDTH, height: OG_HEIGHT };
  const record = CODE.test(segment) ? await deps.load(segment) : null;
  if (!record) {
    return new ImageResponse(genericCard(SHARE_FALLBACK_CARD), { ...size, headers: { "Cache-Control": `public, max-age=${CHALLENGE_IMAGE_FALLBACK_SEC}` } });
  }
  const dto = record.dto;
  await tag(challengeCacheTag(segment), deps.addTag ?? addCacheTag);
  const card = shareCard(
    {
      title: challengesYou(dto),
      meta: `${tcTitle(dto.tc)} · ${dto.rated ? "rated" : "casual"}`,
      accuracy: null,
      caption: acceptBody(dto),
      board: { fen: dto.position?.fen ?? START_FEN, orientation: inviteeSide(dto) ?? "w", last: null, arrow: null, badge: null },
      label: "Challenge",
    },
    siteOrigin(),
  );
  return new ImageResponse(card, { ...size, headers: challengeImageHeaders(segment, dto.creator.ref) });
}

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
