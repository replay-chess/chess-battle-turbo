// The launch's Content-Security-Policy (phase-13 plan §7.10 "csp-enforce off: report-only for 7 days", §12.3
// public-smoke "response headers include HSTS and the CSP", §8.11 T+7 d; verify-1 plan-completeness F3, decision
// P13-D31). P1's lib/security/csp.ts was never built, so the policy lives here and next.config.js `headers()` adds it.
//
// Only a NEXT_PUBLIC_LAUNCH_EDGE=on build carries it (production and the launch preview): off, the headers are exactly
// today's. The header is `Content-Security-Policy-Report-Only` until the deploy switch CSP_ENFORCE=on (a build-time
// value: headers are static, so the plan's PostHog flag `csp-enforce` cannot switch them; the owner flips the env at
// T+7 d once the report-only week shows no violation from the app itself). Reports go to CSP_REPORT_URI (the Sentry
// project's security endpoint; https, or http on loopback for the local sink) through both `report-uri` and
// `report-to` (with a `Reporting-Endpoints` header). A report-only policy without an endpoint has no effect and makes
// Chrome warn on every page, so without CSP_REPORT_URI no report-only header is sent (the manifest requires it in
// production). `frame-ancestors` is in the enforcing policy only (browsers ignore it, with a warning, in report-only;
// X-Frame-Options: DENY covers framing meanwhile).
//
// Remote images: exactly next.config.js `images.remotePatterns` (passed in as `imageHosts`), never a list of its own, so
// the Chess.com image host leaves the CSP when preflight P19's remedy removes it from remotePatterns (verify-1 re-run
// N3; P4 D4-26: until the owner's review the host must be absent from both).
// The sources are what the app loads today: its own origin (pages, /_next, /ingest PostHog proxy, /monitoring Sentry
// tunnel), Clerk's frontend API (the production instance's clerk.<site host> and the development instances), Cloudflare
// Turnstile and Clerk's bot protection (`*.protect.clerk.com`: its loader, bootstrap and probe), Vercel's scripts (BotID, analytics), the media host (R2), Google Fonts, the socket
// origin (wss), and the Stockfish worker (blob: workers, WebAssembly compile). Inline scripts and styles are allowed:
// Next's App Router injects inline bootstrap scripts without nonces in this build.

/** @param {string | undefined} url */
function originOf(url) {
  try {
    return url ? new URL(url).origin : null;
  } catch {
    return null;
  }
}

/** @param {string | undefined} url ws(s)://host → wss://host (and ws:// for a local http socket) */
function wsOriginOf(url) {
  const o = originOf(url);
  if (!o) return null;
  return o.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
}

/** The report endpoint: https, or http on a loopback host (the local sink); null otherwise. */
export function reportUriOf(env) {
  const raw = (env.CSP_REPORT_URI ?? "").trim();
  if (/^https:\/\/\S+$/.test(raw)) return raw;
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/\S*$/.test(raw)) return raw;
  return null;
}

/**
 * The policy string for this build's env.
 * @param {Record<string, string | undefined>} env
 * @param {{ enforce?: boolean; imageHosts?: readonly string[] }} [opts] `imageHosts`: next.config.js remotePatterns hosts
 */
export function cspPolicy(env, opts = {}) {
  const site = originOf(env.NEXT_PUBLIC_SITE_URL);
  const siteHost = site ? new URL(site).hostname.replace(/^www\./, "") : null;
  // Clerk's bot protection probes its hosts on several ports (8443, 18443, 2082, 992 seen): any port there.
  const clerk = ["https://*.clerk.accounts.dev", "https://*.protect.clerk.com", "https://*.protect.clerk.com:*", ...(siteHost ? [`https://clerk.${siteHost}`] : [])];
  const media = originOf(env.NEXT_PUBLIC_MEDIA_URL);
  const socket = wsOriginOf(env.NEXT_PUBLIC_WEBSOCKET_URL);
  const turnstile = "https://challenges.cloudflare.com";
  const vercel = "https://va.vercel-scripts.com";
  const directives = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", ...clerk, turnstile, vercel],
    "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
    "img-src": ["'self'", "data:", "blob:", ...(opts.imageHosts ?? []).map((h) => `https://${h}`), ...(media ? [media] : [])],
    "font-src": ["'self'", "data:", "https://fonts.gstatic.com"],
    "connect-src": ["'self'", ...clerk, ...(socket ? [socket] : []), ...(media ? [media] : []), vercel],
    "media-src": ["'self'", "blob:", ...(media ? [media] : [])],
    "worker-src": ["'self'", "blob:"],
    "frame-src": ["'self'", ...clerk, turnstile],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    ...(opts.enforce ? { "frame-ancestors": ["'none'"] } : {}),
  };
  const report = reportUriOf(env);
  const parts = Object.entries(directives).map(([k, v]) => `${k} ${[...new Set(v)].join(" ")}`);
  if (report) parts.push(`report-uri ${report}`, "report-to csp");
  return parts.join("; ");
}

/**
 * next.config.js `headers()` entries: none unless the launch switch is on.
 * @param {Record<string, string | undefined>} env
 * @param {{ imageHosts?: readonly string[] }} [opts] next.config.js remotePatterns hosts
 */
export function cspHeaders(env, opts = {}) {
  if (env.NEXT_PUBLIC_LAUNCH_EDGE !== "on") return [];
  const enforce = env.CSP_ENFORCE === "on";
  const report = reportUriOf(env);
  if (!enforce && !report) return [];
  const headers = [{ key: enforce ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only", value: cspPolicy(env, { enforce, imageHosts: opts.imageHosts }) }];
  if (report) headers.push({ key: "Reporting-Endpoints", value: `csp="${report}"` });
  return [{ source: "/(.*)", headers }];
}
