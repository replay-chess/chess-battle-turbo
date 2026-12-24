// Server-side product events (phase-02 plan 10.1, 7.8): `game_started`, `game_ended`, `game_aborted`,
// `rematch_expired` come from the reducer's `track` effects and go to PostHog with `posthog-node` (`distinct_id` =
// the user ref; never FEN, PGN or move text). Batched (`flushAt: 20`, `flushInterval: 10 s`) and flushed on drain.
// Unset POSTHOG_PROJECT_KEY → events are skipped. In CI and local e2e POSTHOG_HOST points at P1's telemetry sink.
//
// Every event waits for the player's stored consent (@repo/domain/consent/analytics; docs/native/BACKEND-COMPLIANCE.md
// C1): capture() only queues, and one statement per burst reads which players allow analytics. The game server sends
// no service events, so without consent, or when the choice cannot be read (replay_realtime needs
// packages/db/scripts/roles/socket.p14.sql), an event is dropped.
import { createConsentQueue, type AnalyticsConsentLookup } from "@repo/domain/consent/analytics";
import { PostHog } from "posthog-node";
import type { Logger, Telemetry } from "../ports";

export interface ServerTelemetry extends Telemetry {
  /** Flushes the queue (drain). Resolves within `timeoutMs`. */
  shutdown(timeoutMs?: number): Promise<void>;
}

export const NOOP_SERVER_TELEMETRY: ServerTelemetry = {
  capture() {},
  shutdown: () => Promise.resolve(),
};

export function createPostHogTelemetry(
  config: { key: string; host: string } | null,
  log: Logger,
  options: { allowed: AnalyticsConsentLookup; flushAt?: number; flushIntervalMs?: number; consentDelayMs?: number },
): ServerTelemetry {
  if (!config) return NOOP_SERVER_TELEMETRY;
  const client = new PostHog(config.key, {
    host: config.host,
    flushAt: options.flushAt ?? 20,
    flushInterval: options.flushIntervalMs ?? 10_000,
  });
  client.on("error", (error: unknown) => log.warn("posthog delivery failed", { err: String(error) }));
  const queue = createConsentQueue({
    allowed: options.allowed,
    send: (event) => client.capture(event),
    onError: (error) => log.warn("posthog events not sent (the consent lookup or the capture failed)", { err: String(error) }),
    ...(options.consentDelayMs === undefined ? {} : { delayMs: options.consentDelayMs }),
  });
  return {
    capture(event, distinctId, props) {
      queue.push({ distinctId, event, properties: props });
    },
    async shutdown(timeoutMs = 3_000) {
      try {
        // The database may be the reason for the shutdown: the last lookup gets half of the time.
        await Promise.race([queue.drain(), new Promise<void>((resolve) => setTimeout(resolve, timeoutMs / 2).unref())]);
        await client.shutdown(timeoutMs / 2);
      } catch (error) {
        log.warn("posthog shutdown failed", { err: String(error) });
      }
    },
  };
}
