// This file configures the initialization of Sentry on the client.
// The added config here will be used whenever a users loads a page in their browser.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/

import { bootAnalytics } from "./lib/analytics/analytics-boot.consent-off";
import { CONSENT_BAR, PUBLIC_V3 } from "./lib/p11/switches";
import { loadSentry, loadedSentry, sentryEnabled } from "./lib/sentry/lazy";
import type { NavigationType } from "./lib/shell/nav-history";
import "./lib/shell/nav-history";
// fix-r13: the navigation watch (hairline state + lost-navigation watchdog) from the first moment of the page.
import "./lib/shell/nav-watch";
// fix-r14: the router's navigation fetch waits for the connection instead of failing into a full load while offline.
import "./lib/shell/rsc-offline-hold";
import { installChunkRetry } from "./lib/pwa/chunk-retry";
import { currentSlowDocument } from "./lib/analytics/slow-document";
import { installStylesheetRejectionGuard } from "./lib/shell/stylesheet-rejections";

// First, before the Sentry listeners below: a runtime stylesheet whose load failed (WebKit: cut by a navigation) is not an
// unhandled rejection (lib/shell/stylesheet-rejections.ts).
installStylesheetRejectionGuard();

// Before the App Router reads the first paint's RSC payload: a chunk that fails to load is retried (lib/pwa/chunk-retry.ts).
// The chunks that payload names (the route groups' layouts and pages) are asked for while the router hydrates, before
// any app module has run, so the root layout's providers (which also call it; idempotent) were too late for them: a
// load WebKit cut mid-hydration (the page reloaded or left) was reported at once as "ChunkLoadError: Loading chunk N
// failed" (regression: webkit-route-chunk-abort, CI 43637337703 review-walkthrough ?m=2 reload, chunk 2563 =
// app/(app)/layout). With the wrapper in place first, that load is retried, and on a page being left the retry
// outlives the document, so nothing is reported.
installChunkRetry();

const CLIENT_TRACE_RATE = 0.1;

// Sentry loads after start-up (lib/sentry/lazy.ts, FIX-2): the SDK left the shared First Load JS of every route. Errors
// thrown before it has loaded are kept here (at most EARLY_MAX) and reported once init has run.
const EARLY_MAX = 20;
const early: unknown[] = [];
const keepEarly = (e: ErrorEvent | PromiseRejectionEvent) => {
  if (early.length < EARLY_MAX) early.push("reason" in e ? e.reason : (e.error ?? e.message));
};
if (sentryEnabled()) {
  window.addEventListener("error", keepEarly);
  window.addEventListener("unhandledrejection", keepEarly);
}

// The P11 scrubber (lib/sentry/p11.ts, WP-G) comes with the SDK, after start-up, so it stays out of every route's
// first load (INTEGRATE-3: the shared main-app chunk had pushed /onboarding/confirm over its budget). If it cannot be
// loaded, Sentry is not started at all: no event ever leaves without it.
void loadSentry().then(async (Sentry) => {
  if (!Sentry) return;
  const scrub = await import("./lib/sentry/p11").then((m) => m.scrubClientEvent, () => null);
  if (!scrub) return;
  // The share-code redaction (lib/analytics/share-redaction.ts) is only read by this config and Replay below, so it comes
  // with the SDK too: in the shared main-app chunk it cost every route ~1.2 kB gzip (ci-resume, bundle budgets). Like the
  // scrubber, Sentry is not started without it.
  const redaction = await import("./lib/analytics/share-redaction").catch(() => null);
  if (!redaction) return;
  const { replayShareRedaction, sentryShareRedaction } = redaction;
  // fix-r4 (staging 2026-12-15 finding 14; plan D6, Q2, Q21): with the consent bar, only error capture leaves the
  // browser before consent. Sessions, traces, metrics and logs wait for the analytics choice, read at send time
  // (lib/sentry/consent-gate.ts). If the gate cannot be loaded, Sentry is not started (as with the scrubber).
  const gate = CONSENT_BAR ? await import("./lib/sentry/consent-gate").catch(() => null) : null;
  if (CONSENT_BAR && !gate) return;
  Sentry.init({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    // "dev" on the dev deployment, "production" on prod, NODE_ENV locally.
    environment: process.env.NEXT_PUBLIC_APP_ENV || process.env.NODE_ENV || "development",
    // fix-r24 A: `web@<build id>` (config/build/sentry-release.mjs, inlined by next.config.js), the name the build
    // uploaded the source maps under; unset locally.
    // eslint-disable-next-line turbo/no-undeclared-env-vars
    release: process.env.RC_SENTRY_RELEASE || undefined,

    // Session Replay is lazy-loaded below (FIX-1): bundled, it put ~38 kB gzipped of rrweb into every route's first load.
    integrations: [],

    // 10% of client traces (phase-01 plan 10.2): enough for p75 navigation timings within the free quota. With the
    // consent bar, only after the analytics choice (Q21: no anonymous performance data without consent).
    ...(gate ? { tracesSampler: gate.consentTracesSampler(CLIENT_TRACE_RATE) } : { tracesSampleRate: CLIENT_TRACE_RATE }),
    // Every envelope is filtered by the visitor's current choice before it is sent (errors always; the rest with consent).
    ...(gate ? { transport: gate.consentGatedTransport(Sentry.makeFetchTransport) } : {}),
    // Enable logs to be sent to Sentry
    enableLogs: true,

    // Define how likely Replay events are sampled.
    // This sets the sample rate to be 10%. You may want this to be 100% while
    // in development and sample at a lower rate in production
    // Phase 11 (plan §8.5, §10.3; WP-G): with the consent bar (NEXT_PUBLIC_CONSENT_BAR on) Replay records only around
    // an error, and only after the visitor allowed "Error replay".
    replaysSessionSampleRate: CONSENT_BAR ? 0 : 0.1,

    // Define how likely Replay events are sampled when an error occurs.
    replaysOnErrorSampleRate: 1.0,

    // No IPs, cookies or request bodies (phase-01 plan 10.2). A Sentry user, when set, is { id: ref }, never the
    // email. https://docs.sentry.io/platforms/javascript/guides/nextjs/configuration/options/#sendDefaultPii
    sendDefaultPii: false,

    // Share codes (/r/<code>, a bearer capability) are rewritten to /r/:code in every event, transaction and
    // breadcrumb before it leaves the browser (lib/analytics/share-redaction.ts, FIX-2).
    ...sentryShareRedaction,
    // Phase 11 (plan §10.3, §11; WP-G): then no cookies, no redirect_url/email/token/code/session_id values, and no
    // event whose text carries an email address (lib/sentry/p11.ts). Only removes data, so it runs in every build.
    beforeSend: (event) => scrub(sentryShareRedaction.beforeSend(event)),
  });
  window.removeEventListener("error", keepEarly);
  window.removeEventListener("unhandledrejection", keepEarly);
  for (const e of early.splice(0)) Sentry.captureException(e);
  // Session Replay (sampled as configured above), fetched from Sentry's CDN after start-up, so it never weighs on the
  // first load (the /r Lighthouse gate, G5). With the consent bar it loads only after "Error replay" consent
  // (lib/consent/apply.ts, below and in ConsentRoot).
  if (!CONSENT_BAR) {
    void Sentry.lazyLoadIntegration("replayIntegration")
      .then((replay) => Sentry.addIntegration(replay(replayShareRedaction)))
      .catch(() => undefined);
  }
});

/**
 * Records the Sentry navigation span, then tells the app shell a navigation
 * started (SPEC 3.10): the route hairline and the in-app history counter
 * (lib/shell/nav-history.ts, imported above so it counts from the first load)
 * listen for `rc:navigation-start`.
 */
export function onRouterTransitionStart(url: string, navigationType: NavigationType) {
  // Before the SDK has loaded there is no tracing to attach the navigation to.
  loadedSentry()?.captureRouterTransitionStart(url, navigationType);
  window.dispatchEvent(new CustomEvent("rc:navigation-start", { detail: { url, navigationType } }));
}

// PostHog product analytics (lib/analytics/analytics-boot.*): today's eager boot, or with NEXT_PUBLIC_CONSENT_BAR on
// the consent-gated one (phase-11 plan D6, §8.5; WP-G). A variant point, so an ON build's shared first load carries
// neither posthog-client nor the consent cookie parser.
bootAnalytics();

// Vercel BotID (phase-11 plan §7.8, §11 "Contact abuse"; WP-B's POST /api/contact verifies it with checkBotId): the
// client challenge for the v3 contact form, loaded after start-up so it stays out of the first load. Essential
// (abuse protection), not analytics: it does not wait for consent. Only the v3 site has the form.
// Only on Vercel deployments (NEXT_PUBLIC_VERCEL_ENV is a Vercel system variable), like the server's check in
// lib/support/contact-deps.server.ts (VERCEL === "1"): elsewhere there is no BotID service, the challenge script 404s
// and the wrapped fetch to /api/contact fails (found by WP-B's contact e2e on the local stack).
if (PUBLIC_V3 && process.env.NEXT_PUBLIC_VERCEL_ENV) {
  void import("botid/client/core")
    .then(({ initBotId }) => initBotId({ protect: [{ path: "/api/contact", method: "POST" }] }))
    .catch(() => undefined);
}

// fix-r3 (lost requests): a page load whose first byte or body took 5 s or more is reported once after `load`
// (`slow_request` kind "document", consent-gated like every event). The check is a few lines; the reporter is a lazy
// chunk fetched only for a slow load.
const reportSlowLoad = () => {
  const slow = currentSlowDocument();
  if (slow) void import("./lib/analytics/system-events").then((m) => m.reportSlowDocument(slow)).catch(() => undefined);
};
if (document.readyState === "complete") setTimeout(reportSlowLoad, 0);
else window.addEventListener("load", () => setTimeout(reportSlowLoad, 0), { once: true });
