// The hub's first paint (phase-09 plan §5.3 hub row): one `Promise.all` of the practice positions (the P8 seam,
// `unstable_cache` tag `positions`, 0 DB warm), the viewer's live human game (`games_open_idx`) and the remembered
// choices (`user_settings` PK). The position of the day is a pure function of the UTC day and the generated
// `LEGEND_POOL` (0 DB); the ratings come with the viewer read; the flags from P1's server flags. No client fetch on mount.
import "server-only";
import { LEGEND_POOL } from "@repo/game-core/matchmaking/legend-pool";
import { legendPoolUsable, positionOfTheDay } from "@repo/game-core/matchmaking/position-of-day";
import type { Viewer } from "@/lib/auth/viewer";
import { getLiveGameFor, type LiveGame } from "@/lib/data/play";
import { getPlayPrefs } from "@/lib/data/prefs";
import { hubPractice } from "@/lib/play/legend-source";
import { buildHubInitial, type HubInitial } from "./hub-data";
import { initialOverrides } from "./hub-state";

export async function loadHub(...args: Parameters<typeof loadHubData>): Promise<HubInitial> {
  return (await loadHubData(...args)).initial;
}

/** The page's props and the live game in full (GET /api/play/hub answers its mode, status and colour too). */
export async function loadHubData(
  viewer: Viewer,
  flags: Readonly<Record<string, boolean>>,
  params: Record<string, string | string[] | undefined>,
  now: Date,
): Promise<{ initial: HubInitial; liveGame: LiveGame | null }> {
  // The Legend list: Phase 8's verified practice set (P8 slugs, CTA → /play/legend/<slug>) with `learn-v3` on, else the
  // pre-P8 list (referenceIds, CTA → a bot game from the position).
  const [practice, liveGame, prefs] = await Promise.all([hubPractice(flags["learn-v3"] === true, now), getLiveGameFor(viewer), getPlayPrefs(viewer)]);
  const initial = buildHubInitial(
    {
      practice: practice.items,
      legendPractice: practice.practice,
      legendPool: LEGEND_POOL,
      legendPoolFlag: flags["online-legend-pool"] === true,
      liveGame: liveGame ? { ref: liveGame.ref, opponentName: liveGame.opponentName } : null,
      prefs,
      viewer: {
        ref: viewer.ref,
        name: viewer.user.name,
        avatarUrl: viewer.user.avatarUrl,
        ratings: viewer.ratings,
        price: { priceCents: viewer.entitlement.priceCents ?? null, interval: viewer.entitlement.interval ?? null },
      },
      params,
      now,
    },
    { positionOfTheDay, usable: legendPoolUsable, overrides: initialOverrides(params, prefs.play) },
  );
  return { initial, liveGame };
}
