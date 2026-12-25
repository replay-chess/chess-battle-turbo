// This file configures the initialization of Sentry for edge features (middleware, edge routes, and so on).
// The config you add here will be used whenever one of the edge features is loaded.
// Note that this config is unrelated to the Vercel Edge Runtime and is also required when running locally.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import * as Sentry from "@sentry/nextjs";
import { sentryScrubOptions } from "./lib/sentry/scrub";
import { tracesSampler } from "./lib/sentry/traces-sampler";
import { withP11Sampling } from "./lib/sentry/p11";

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  // "dev" on the dev deployment, "production" on prod, NODE_ENV locally.
  environment: process.env.NEXT_PUBLIC_APP_ENV || process.env.NODE_ENV || "development",
  // fix-r24 A: `web@<build id>` built here from NEXT_PUBLIC_BUILD_ID (not through next.config `env`: that ran the Vercel build out of memory); unset locally.
   
  release: process.env.NEXT_PUBLIC_BUILD_ID ? `web@${process.env.NEXT_PUBLIC_BUILD_ID}` : undefined,

  // Per-route sampling (plan §10.2): billing and webhooks always, health never, pages 1.0
  // on dev, 0.1 otherwise. An incoming socket-server trace keeps its parent's decision.
  // Phase 11 (plan §10.3; WP-G): the maintenance-notice poll (/api/system/notice) is never traced. Safe with every
  // switch off: it samples a new route only.
  tracesSampler: withP11Sampling((ctx) => tracesSampler(ctx)),

  // Enable logs to be sent to Sentry
  enableLogs: true,

  // No default PII. Users are identified by their reference id only, set explicitly (plan §10.2, AA F-13).
  // In @sentry/nextjs 10 `sendDefaultPii: false` removes only the IP: request headers (Clerk session JWT,
  // Bearer CRON_SECRET, x-internal-token, test tokens), cookies and bodies are still attached. `beforeSend` /
  // `beforeSendTransaction` strip them in code (lib/sentry/scrub.ts).
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/configuration/options/#sendDefaultPii
  sendDefaultPii: false,
  ...sentryScrubOptions,
});
