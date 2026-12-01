// The hub's first paint (phase-09 plan §5.3 hub row): one `Promise.all` of the practice positions (the P8 seam,
// `unstable_cache` tag `positions`, 0 DB warm), the viewer's live human game (`games_open_idx`) and the remembered
// choices (`user_settings` PK). The position of the day is a pure function of the UTC day and the generated
// `LEGEND_POOL` (0 DB); the ratings come with the viewer read; the flags from P1's server flags. No client fetch on mount.
import "server-only";
import { LEGEND_POOL } from "@repo/game-core/matchmaking/legend-pool";
import { legendPoolUsable, positionOfTheDay } from "@repo/game-core/matchmaking/position-of-day";
import type { Viewer } from "@/lib/auth/viewer";
import { getLiveGameFor } from "@/lib/data/play";
import { getPlayPrefs } from "@/lib/data/prefs";
import { practicePositions } from "@/lib/play/legend-source";
import { buildHubInitial, type HubInitial } from "./hub-data";
import { initialOverrides } from "./hub-state";

export async function loadHub(
  viewer: Viewer,
  flags: Readonly<Record<string, boolean>>,
  params: Record<string, string | string[] | undefined>,
  now: Date,
): Promise<HubInitial> {
  const [practice, liveGame, prefs] = await Promise.all([practicePositions(), getLiveGameFor(viewer), getPlayPrefs(viewer)]);
  return buildHubInitial(
    {
      practice: practice.items,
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
}
