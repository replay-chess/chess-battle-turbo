// Helpers of the consent specs (phase-11 plan §12.3; owner WP-G).
//
// `signInOnV3`: a Clerk ticket sign-in that starts on /sign-in (the (auth) layout loads Clerk) instead of `/`. On a
// NEXT_PUBLIC_PUBLIC_V3 build the landing is static and never loads clerk-js (D2), so the shared `signIn()` fixture,
// which waits for window.Clerk on `/`, cannot be used there (request in the WP-G hand-back).
// `watchTelemetry`: records, and answers locally, every request a telemetry vendor would see (PostHog `/ingest`,
// Google Analytics, Sentry's CDN for the Replay bundle, Replay envelopes). Nothing leaves the machine.
import type { BrowserContext, Page, Request } from "@playwright/test";
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { allowLocalhostDomainCookies, ensureViewer } from "../../../fixtures/auth";

export async function signInOnV3(page: Page, email: string): Promise<void> {
  await allowLocalhostDomainCookies(page);
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in", { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction(() => (window as unknown as { Clerk?: { loaded?: boolean } }).Clerk?.loaded === true, null, {
    timeout: 60_000,
  });
  await clerk.signIn({ page, emailAddress: email });
  const viewer = await ensureViewer(page);
  if (!viewer.onboarded) throw new Error("the shared member must be onboarded");
  // Leave /sign-in with a full load, so Clerk's own after-sign-in redirect cannot interrupt the spec's next goto.
  await page.goto("/home", { waitUntil: "load", timeout: 120_000 });
}

export type TelemetryWatch = { ingest: string[]; ga: string[]; replay: string[]; all: () => string[] };

export async function watchTelemetry(context: BrowserContext): Promise<TelemetryWatch> {
  const w: TelemetryWatch = { ingest: [], ga: [], replay: [], all: () => [...w.ingest, ...w.ga, ...w.replay] };
  await context.route("**/ingest/**", (route) => {
    w.ingest.push(route.request().url());
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await context.route(/googletagmanager\.com|google-analytics\.com/, (route) => {
    w.ga.push(route.request().url());
    return route.fulfill({ status: 204, body: "" });
  });
  await context.route(/browser\.sentry-cdn\.com/, (route) => {
    if (/replay/i.test(route.request().url())) w.replay.push(route.request().url());
    return route.fulfill({ status: 200, contentType: "text/javascript", body: "" });
  });
  context.on("request", (req: Request) => {
    const body = req.postData() ?? "";
    if (body.includes('"type":"replay_event"') || body.includes('"type":"replay_recording"')) w.replay.push(req.url());
  });
  return w;
}
