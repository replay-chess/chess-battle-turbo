import * as Sentry from "@sentry/node";
import { socketSentryRelease } from "./obs/release";
import { tournamentTraceRate } from "./tournaments/spans";

Sentry.init({
  // Sentry project replay-chess-uf/replay-chess-websocket; unset disables reporting
  dsn: process.env.SENTRY_DSN,
  // APP_ENV is "dev" on the dev server and "production" on prod.
  environment: process.env.APP_ENV || process.env.NODE_ENV || "development",
  // fix-r24 A: `websocket@<image tag>` (RELEASE_TAG, written by deploy-oci.yml); unset locally.
  release: socketSentryRelease(process.env),
  // Commands are sampled at 10 %; errors are always sent (phase-02 plan 10.2). P12 (phase-12 plan §10.2): the arena's
  // scheduler fires and mirror loads at 1.0, its pairing batches at 0.1 (src/tournaments/spans.ts); a child span keeps
  // its parent's decision.
  tracesSampler: ({ name, inheritOrSampleWith }) => tournamentTraceRate(name) ?? inheritOrSampleWith(0.1),
  enableLogs: true,
  // The 60 s metrics push of src/obs/metrics.ts (ws.loop_lag_ms, ws.outbox.*, ws.persist.*, …).
  enableMetrics: true,
  // No IP addresses, cookies or request bodies in events (plan §10.2).
  sendDefaultPii: false,
  serverName: "web-socket",
});
