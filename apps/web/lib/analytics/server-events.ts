// Server-side game events (phase-02 plan §10.1): `bot_game_started` (POST /api/games) and `bot_game_completed`
// (POST /api/games/[ref]/complete), sent with posthog-node inside `after()`, so telemetry never delays or fails a
// response. `distinct_id` is the viewer's public ref (never an email or a Clerk id). Skipped when no PostHog key is
// configured. The registry (`@repo/analytics`) owns the property sets; the e2e sink validates them.
import type { EventProps, GameServerEventName } from "@repo/analytics";
import { serverAppEnv, serverCapturer } from "@/lib/analytics/server-capture";

/** Sends one registered game server event. Call it inside `after()`. Never throws. */
export async function captureGameServerEvent<N extends GameServerEventName>(
  event: N,
  props: EventProps<N>,
  distinctId: string,
): Promise<void> {
  try {
    const client = await serverCapturer();
    if (!client) return;
    client.capture({ distinctId, event, properties: { ...props, app_env: serverAppEnv() } });
    await client.flush();
  } catch {
    // Telemetry must never fail a game request.
  }
}
