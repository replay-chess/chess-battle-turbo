// fix-r6 (coach run 8 findings: "Profile rating cards disagree with the sidebar: A's blitz shows 3246 against 2679, B's
// 2600 against 2721"). With `account-v3` off (dev today) /profile is the legacy page, whose only rating strip was the
// linked Chess.com profile's ratings, unlabelled. The page now leads with the ReplayChess ratings by the one rating rule
// the sidebar uses (lib/games/displayed-rating.ts: the player_ratings row, else the seed rule; "?" while provisional),
// and the Chess.com strip is named as such.
import { isProvisional } from "@repo/game-core/rating/game";
import { viewerRatingsOf, type ViewerRatingsSource } from "@/lib/auth/viewer-dto";

export type LegacyReplayRating = { rating: number; provisional: boolean } | null;
export type LegacyReplayRatings = { bullet: LegacyReplayRating; blitz: LegacyReplayRating; rapid: LegacyReplayRating };

/** The ReplayChess rating per pool, as the sidebar shows it; null for a pool with nothing known (the default 1500). */
export function legacyReplayRatings(src: ViewerRatingsSource): LegacyReplayRatings {
  const out: LegacyReplayRatings = { bullet: null, blitz: null, rapid: null };
  for (const r of viewerRatingsOf(src)) {
    if (r.source === "default") continue;
    const key = r.pool === "BULLET" ? "bullet" : r.pool === "BLITZ" ? "blitz" : "rapid";
    out[key] = { rating: Math.round(r.rating), provisional: isProvisional(r.games) };
  }
  return out;
}
