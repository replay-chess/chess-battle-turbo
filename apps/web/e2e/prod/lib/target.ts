// The production smoke's target and shared fixtures (phase-13 plan §12.3, §11.6, §10.1). Pure configuration and
// Playwright fixtures; no app code, no database: the prod specs only see what a visitor of the target sees.
//
// Target: PROD_SMOKE_BASE_URL (default https://www.playchess.tech; https://next.playchess.tech in rehearsals; a
// loopback production-mode build for local runs). The socket box: PROD_WS_ORIGIN (default
// https://ws-chess.playchess.tech; a local Caddy in front of the stack socket and worker for local runs).
//
// Telemetry: every request to PostHog's proxy path (/ingest) is answered here and never forwarded, on every target:
// the smoke's own anonymous events never reach a production project (so no dashboard has to filter them), and the
// telemetry spec reads the bodies it would have sent.
import zlib from "node:zlib";
import { test as deviceTest, expect } from "../../devices/helpers";
import type { BrowserContext, Request } from "@playwright/test";

type Env = Record<string, string | undefined>;

export const DEFAULT_BASE_URL = "https://www.playchess.tech";
export const DEFAULT_WS_ORIGIN = "https://ws-chess.playchess.tech";
export const CANONICAL_HOST = "www.playchess.tech";
export const PRELAUNCH_HOST = "next.playchess.tech";

export function baseUrl(env: Env = process.env): string {
  return (env.PROD_SMOKE_BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, "");
}

export function wsOrigin(env: Env = process.env): string {
  return (env.PROD_WS_ORIGIN || DEFAULT_WS_ORIGIN).replace(/\/$/, "");
}

export function isLoopbackUrl(url: string): boolean {
  const host = new URL(url).hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

export function targetHost(env: Env = process.env): string {
  return new URL(baseUrl(env)).hostname;
}

/** Runs against a live (non-loopback) host only in CI or with an explicit opt-in (never by accident from a laptop). */
export function assertTargetAllowed(env: Env = process.env): void {
  const url = baseUrl(env);
  if (!/^https?:\/\//.test(url)) throw new Error(`PROD_SMOKE_BASE_URL must be an http(s) origin`);
  if (isLoopbackUrl(url)) return;
  if (env.CI === "true" || env.PROD_SMOKE_LIVE === "1") return;
  throw new Error(
    `refusing to run the production smoke against ${new URL(url).host} outside CI: set PROD_SMOKE_BASE_URL to a local ` +
      `production-mode server, or PROD_SMOKE_LIVE=1 when you mean the live site`,
  );
}

/** The commit the deployment must report in /api/health (`buildId`); unset = not checked. */
export const expectedSha = (env: Env = process.env): string | null => env.PROD_SMOKE_EXPECT_SHA || null;

/** A body PostHog's client would send, decoded (gzip-js / gzip / base64 form / plain JSON). */
export function decodeIngestBody(req: Pick<Request, "url" | "postDataBuffer">): unknown[] {
  const buf = req.postDataBuffer();
  if (!buf || buf.length === 0) return [];
  const url = req.url();
  let text: string;
  if (/compression=gzip/.test(url) || (buf[0] === 0x1f && buf[1] === 0x8b)) text = zlib.gunzipSync(buf).toString("utf8");
  else text = buf.toString("utf8");
  if (text.startsWith("data=")) text = Buffer.from(decodeURIComponent(text.slice(5)), "base64").toString("utf8");
  const parsed = JSON.parse(text) as unknown;
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object" && Array.isArray((parsed as { batch?: unknown[] }).batch)) return (parsed as { batch: unknown[] }).batch;
  return [parsed];
}

export type CapturedEvent = { event: string; properties: Record<string, unknown>; $set?: Record<string, unknown> };
export type IngestLog = { requests: string[]; events: CapturedEvent[] };

/** Answers /ingest locally (config with nothing enabled, 200 for events) and records what would have been sent. */
export async function stubIngest(context: BrowserContext): Promise<IngestLog> {
  const log: IngestLog = { requests: [], events: [] };
  await context.route("**/ingest/**", async (route) => {
    const req = route.request();
    log.requests.push(req.url());
    if (req.method() === "POST") {
      try {
        for (const e of decodeIngestBody(req)) if (e && typeof e === "object" && "event" in e) log.events.push(e as CapturedEvent);
      } catch {
        // an undecodable body is still counted as a request
      }
    }
    if (/\/config\.js(\?|$)/.test(req.url())) return route.fulfill({ status: 200, contentType: "application/javascript", body: "" });
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  return log;
}

/**
 * `test` for the prod specs: the devices fixture (consent cookie "essential only" unless `deviceConsent: false`,
 * safe-area insets) plus the /ingest stub on every context (`ingest`).
 */
export const test = deviceTest.extend<{ ingest: IngestLog }>({
  ingest: [
    async ({ context }, provide) => {
      await provide(await stubIngest(context));
    },
    { auto: true },
  ],
});
export { expect };

/** Emails anywhere in a value (the PII guard: no event or person property may hold one). */
export function findEmails(value: unknown, path = "$"): string[] {
  const out: string[] = [];
  if (typeof value === "string") {
    if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(value)) out.push(path);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => out.push(...findEmails(v, `${path}[${i}]`)));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) out.push(...findEmails(v, `${path}.${k}`));
  }
  return out;
}
