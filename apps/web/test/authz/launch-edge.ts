// Authorisation rows for the three Phase 13 middleware rules (phase-13 plan §12.2 "the P1 generated authorisation matrix
// gains rows for the three middleware rules"; §5.5, §7.1 R3–R5, §11.3; QA package). Read by:
//   - test/authz/launch-edge.authz.test.ts: every row's outcome equals what lib/launch/* decides (unit), and with
//     AUTHZ_BASE_URL + AUTHZ_LAUNCH_EDGE=1 (a running NEXT_PUBLIC_LAUNCH_EDGE=on build) every anonymous row over HTTP;
//   - e2e/specs/launch/launch-edge.spec.ts: the signed-in rows (allow-listed and other member) on the launch-edge build.
// A change to who gets what on the launch edge has to change this table on purpose.
//
// Hosts: the headers a request names its host with (LAUNCH_EDGE_REQUEST_HEADERS: `x-forwarded-host`, what Vercel sets,
// or a `Host` of its own; the gate reads both, lib/launch/prelaunch-gate.ts requestHostsOf). Outcomes:
//   gone       410 `gone` envelope, Cache-Control no-store, x-rc-reload: 1 (legacy tombstone)
//   lane_404   the pre-launch gate's 404: API → `not_found` envelope; documents → the not-found page; no-store, noindex
//   lane_open  an open path on the lane (sign-in, health, webhooks, internal, static files): the usual handler
//   pass       the rules do not apply: the route's usual answer (`status` when the row pins it)
//   lane_rewrite  on the lane, a path the middleware never sees but that renders app content (OG cards, /llms.txt, a
//              dotted sub-path of the Clerk catch-all pages) is rewritten by config/rewrites/p13.mjs to the same
//              not-found page as the gate's (404, the page's own robots noindex; verify-1 security F2)
//   unmatched  the middleware never runs for the path (its matcher leaves out /api/openings, /api/cron, /og, static
//              files…, so the CDN-cached and self-verifying routes cost no middleware call): the usual answer on every
//              host, the lane included. Accepted: public catalogue data or a bearer/HMAC check (QA hand-back)
// `noindexProd`: whether a production build adds `X-Robots-Tag: noindex` for this host (non-canonical hosts only).

export type LaunchEdgeActor = "anonymous" | "allowListed" | "otherMember" | "admin";
export type LaunchEdgeHost = "next" | "www" | "apex" | "vercel" | "nextFqdn" | "nextForged" | "wwwThenNext";
export type LaunchEdgeOutcome = "gone" | "lane_404" | "lane_open" | "lane_rewrite" | "pass" | "unmatched";

export type LaunchEdgeRow = {
  id: string;
  host: LaunchEdgeHost;
  actor: LaunchEdgeActor;
  method: "GET" | "POST";
  path: string;
  outcome: LaunchEdgeOutcome;
  /** The status a LAUNCH_EDGE test build answers (checked over HTTP / in e2e); omitted when it depends on data. */
  status?: number;
  /** Request headers beyond the host (a cross-site mutation). */
  crossSite?: boolean;
  /** Checked over HTTP or in e2e: `http` (anonymous, authz test), `e2e` (signed in), `unit` (no live actor exists). */
  layer: "http" | "e2e" | "unit";
};

/** A readable name per host key (test titles). */
export const LAUNCH_EDGE_HOSTS: Readonly<Record<LaunchEdgeHost, string>> = {
  next: "next.playchess.tech",
  // fix-r32: production is www.playchess.tech (the canonical host); the apex redirects to it (config/redirects/p00-legacy.mjs).
  www: "www.playchess.tech",
  apex: "playchess.tech",
  vercel: "replay-chess-git-launch-replaychess007.vercel.app",
  nextFqdn: "next.playchess.tech.",
  nextForged: "next.playchess.tech (x-forwarded-host www)",
  wwwThenNext: "www.playchess.tech, next.playchess.tech",
};

/**
 * The headers each host key is sent with. The first four name the host by `x-forwarded-host`, as Vercel does. The
 * last three are the spellings the gate once failed open for (verify-1 re-run security finding 1): a trailing-dot FQDN
 * in `Host`, a `Host` of the lane with a forged forwarded www, and a forwarded list whose first entry is www.
 */
export const LAUNCH_EDGE_REQUEST_HEADERS: Readonly<Record<LaunchEdgeHost, Readonly<Record<string, string>>>> = {
  next: { "x-forwarded-host": "next.playchess.tech" },
  www: { "x-forwarded-host": "www.playchess.tech" },
  apex: { "x-forwarded-host": "playchess.tech" },
  vercel: { "x-forwarded-host": "replay-chess-git-launch-replaychess007.vercel.app" },
  nextFqdn: { host: "next.playchess.tech." },
  nextForged: { host: "next.playchess.tech", "x-forwarded-host": "www.playchess.tech" },
  wwwThenNext: { "x-forwarded-host": "www.playchess.tech, next.playchess.tech" },
};

/** Hosts that must carry `X-Robots-Tag: noindex` on a production build (plan §7.1 R5). */
export const NOINDEX_IN_PRODUCTION: Readonly<Record<LaunchEdgeHost, boolean>> = {
  next: true,
  vercel: true,
  // fix-r32: only the public host (NEXT_PUBLIC_SITE_URL's, www.playchess.tech) is canonical; the apex is not (an app
  // rule redirects it to www), and the forwarded list that names www first is read as www (requestHostOf).
  www: false,
  apex: true,
  nextFqdn: true,
  // noindex follows the forwarded host (lib/launch/canonical-host.ts requestHostOf): a forged forwarded www on the lane
  // does not add it here, and needs not: the gate answers that request with its own noindex 404.
  nextForged: false,
  wwwThenNext: false,
};

export const LAUNCH_EDGE_ROWS: readonly LaunchEdgeRow[] = [
  // ── Rule 1: legacy tombstones on the public hosts (§5.5, R4) ──
  { id: "tomb-sync", host: "www", actor: "anonymous", method: "POST", path: "/api/user/sync", outcome: "gone", status: 410, layer: "http" },
  { id: "tomb-sync-below", host: "www", actor: "anonymous", method: "POST", path: "/api/user/sync/extra", outcome: "gone", status: 410, layer: "http" },
  { id: "tomb-ai-game", host: "www", actor: "anonymous", method: "POST", path: "/api/chess/create-ai-game", outcome: "gone", status: 410, layer: "http" },
  { id: "tomb-apex", host: "apex", actor: "anonymous", method: "POST", path: "/api/user/sync", outcome: "gone", status: 410, layer: "http" },
  { id: "tomb-vercel", host: "vercel", actor: "anonymous", method: "POST", path: "/api/user/sync", outcome: "gone", status: 410, layer: "http" },
  // Look-alikes and kept legacy routes are untouched (R10; P1's PII rule keeps /api/user/email a plain 404).
  { id: "tomb-not-me", host: "www", actor: "anonymous", method: "GET", path: "/api/me", outcome: "pass", status: 401, layer: "http" },
  { id: "tomb-not-user-email", host: "www", actor: "anonymous", method: "GET", path: "/api/user/email/someone", outcome: "pass", status: 404, layer: "http" },
  { id: "tomb-not-user-syncx", host: "www", actor: "anonymous", method: "POST", path: "/api/user/syncx", outcome: "pass", status: 404, layer: "http" },
  { id: "tomb-not-games", host: "www", actor: "anonymous", method: "GET", path: "/api/games/cabcdefghijklmnopqrstuvwx", outcome: "pass", status: 401, layer: "http" },
  { id: "tomb-kept-move", host: "www", actor: "anonymous", method: "POST", path: "/api/chess/move", outcome: "pass", status: 401, layer: "http" },
  { id: "tomb-member", host: "www", actor: "otherMember", method: "POST", path: "/api/user/sync", outcome: "gone", status: 410, layer: "e2e" },

  // ── Rule 2: the pre-launch lane (§7.1 R3, §11.3: 404 for everyone but admins and the allow-list, no oracle) ──
  { id: "lane-anon-root", host: "next", actor: "anonymous", method: "GET", path: "/", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-home", host: "next", actor: "anonymous", method: "GET", path: "/home", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-pricing", host: "next", actor: "anonymous", method: "GET", path: "/pricing", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-play", host: "next", actor: "anonymous", method: "GET", path: "/play", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-me", host: "next", actor: "anonymous", method: "GET", path: "/api/me", outcome: "lane_404", status: 404, layer: "http" },
  // The gate runs before the tombstones: a legacy path says nothing more than any other path (QA, edge-steps.ts).
  { id: "lane-anon-tomb", host: "next", actor: "anonymous", method: "POST", path: "/api/user/sync", outcome: "lane_404", status: 404, layer: "http" },
  // Classes that skip Clerk elsewhere (api_no_clerk, public_static) are gated on the lane too.
  { id: "lane-anon-share", host: "next", actor: "anonymous", method: "GET", path: "/r/abcdefgh", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-openings-family", host: "next", actor: "anonymous", method: "GET", path: "/api/openings/index", outcome: "lane_404", status: 404, layer: "http" },
  // Dotted paths that reach the middleware are pages or routes: no extension opens the gate (verify-1 security F2).
  { id: "lane-anon-sitemap", host: "next", actor: "anonymous", method: "GET", path: "/sitemap.xml", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-sitemap-openings", host: "next", actor: "anonymous", method: "GET", path: "/sitemap-openings.xml", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-sign-up", host: "next", actor: "anonymous", method: "GET", path: "/sign-up", outcome: "lane_404", status: 404, layer: "http" },
  // Outside the matcher but app content: rewritten to the not-found page on the lane only.
  { id: "lane-rw-sign-up-dotted", host: "next", actor: "anonymous", method: "GET", path: "/sign-up/x.js", outcome: "lane_rewrite", status: 404, layer: "http" },
  { id: "lane-rw-sign-in-dotted", host: "next", actor: "anonymous", method: "GET", path: "/sign-in/x.json", outcome: "lane_rewrite", status: 404, layer: "http" },
  { id: "lane-rw-og", host: "next", actor: "anonymous", method: "GET", path: "/og/challenge/ABCDEFGH", outcome: "lane_rewrite", status: 404, layer: "http" },
  { id: "lane-rw-llms", host: "next", actor: "anonymous", method: "GET", path: "/llms.txt", outcome: "lane_rewrite", status: 404, layer: "http" },
  { id: "www-unmatched-llms", host: "www", actor: "anonymous", method: "GET", path: "/llms.txt", outcome: "unmatched", status: 200, layer: "http" },
  // The image optimizer never meets the middleware and fetches its local `url` without the host: an OG card through it
  // is rewritten on the lane like /og/* itself (verify-1 re-run security finding 2); other images are untouched.
  { id: "lane-rw-image-og", host: "next", actor: "anonymous", method: "GET", path: "/_next/image?url=%2Fog%2Fchallenge%2FABCDEFGH&w=1080&q=75", outcome: "lane_rewrite", status: 404, layer: "http" },
  { id: "lane-rw-image-og-dots", host: "next", actor: "anonymous", method: "GET", path: "/_next/image?url=%2F.%2Fog%2Fposition%2Fx&w=1080&q=75", outcome: "lane_rewrite", status: 404, layer: "http" },
  { id: "lane-unmatched-image-logo", host: "next", actor: "anonymous", method: "GET", path: "/_next/image?url=%2Fchess-logo-bnw.png&w=64&q=75", outcome: "unmatched", status: 200, layer: "http" },
  // Every spelling of the lane host is the lane (verify-1 re-run security finding 1): the FQDN's trailing dot, a forged
  // forwarded www on top of the lane's Host, a forwarded list that names the lane after www.
  { id: "fqdn-anon-legends", host: "nextFqdn", actor: "anonymous", method: "GET", path: "/legends", outcome: "lane_404", status: 404, layer: "http" },
  { id: "fqdn-anon-me", host: "nextFqdn", actor: "anonymous", method: "GET", path: "/api/me", outcome: "lane_404", status: 404, layer: "http" },
  { id: "fqdn-anon-home", host: "nextFqdn", actor: "anonymous", method: "GET", path: "/home", outcome: "lane_404", status: 404, layer: "http" },
  { id: "fqdn-rw-og", host: "nextFqdn", actor: "anonymous", method: "GET", path: "/og/challenge/ABCDEFGH", outcome: "lane_rewrite", status: 404, layer: "http" },
  { id: "fqdn-rw-llms", host: "nextFqdn", actor: "anonymous", method: "GET", path: "/llms.txt", outcome: "lane_rewrite", status: 404, layer: "http" },
  { id: "fqdn-rw-image-og", host: "nextFqdn", actor: "anonymous", method: "GET", path: "/_next/image?url=%2Fog%2Fchallenge%2FABCDEFGH&w=1080&q=75", outcome: "lane_rewrite", status: 404, layer: "http" },
  { id: "forged-anon-legends", host: "nextForged", actor: "anonymous", method: "GET", path: "/legends", outcome: "lane_404", status: 404, layer: "http" },
  { id: "forged-anon-sitemap", host: "nextForged", actor: "anonymous", method: "GET", path: "/sitemap.xml", outcome: "lane_404", status: 404, layer: "http" },
  { id: "forged-anon-me", host: "nextForged", actor: "anonymous", method: "GET", path: "/api/me", outcome: "lane_404", status: 404, layer: "http" },
  { id: "forged-rw-og", host: "nextForged", actor: "anonymous", method: "GET", path: "/og/challenge/ABCDEFGH", outcome: "lane_rewrite", status: 404, layer: "http" },
  { id: "listed-anon-legends", host: "wwwThenNext", actor: "anonymous", method: "GET", path: "/legends", outcome: "lane_404", status: 404, layer: "http" },
  { id: "listed-rw-llms", host: "wwwThenNext", actor: "anonymous", method: "GET", path: "/llms.txt", outcome: "lane_rewrite", status: 404, layer: "http" },
  // A dotted last segment under a dynamic page meets the middleware (verify-1 re-run security finding 3): the gate's
  // 404 on the lane, and the page's own answer (never a 500) elsewhere.
  { id: "lane-anon-dotted-review", host: "next", actor: "anonymous", method: "GET", path: "/review/x.js", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-dotted-profile", host: "next", actor: "anonymous", method: "GET", path: "/u/p10a_01.json", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-dotted-lesson", host: "next", actor: "anonymous", method: "GET", path: "/learn/lessons/morphy-opera-game.json", outcome: "lane_404", status: 404, layer: "http" },
  { id: "www-dotted-legend", host: "www", actor: "anonymous", method: "GET", path: "/legends/paul-morphy.js", outcome: "pass", status: 404, layer: "http" },
  { id: "www-dotted-share", host: "www", actor: "anonymous", method: "GET", path: "/s/kbhcn179.png", outcome: "pass", layer: "http" },
  { id: "www-dotted-review", host: "www", actor: "anonymous", method: "GET", path: "/review/x.js", outcome: "pass", layer: "http" },
  // Outside the middleware matcher: never gated (see `unmatched` above).
  { id: "lane-unmatched-openings", host: "next", actor: "anonymous", method: "GET", path: "/api/openings", outcome: "unmatched", layer: "http" },
  { id: "lane-unmatched-cron", host: "next", actor: "anonymous", method: "GET", path: "/api/cron/daily", outcome: "unmatched", status: 401, layer: "http" },
  // Open paths the middleware sees: sign-in, the SSO callback, the HMAC-signed internal routes.
  { id: "lane-open-sign-in", host: "next", actor: "anonymous", method: "GET", path: "/sign-in", outcome: "lane_open", status: 200, layer: "http" },
  { id: "lane-open-internal", host: "next", actor: "anonymous", method: "POST", path: "/api/internal/revalidate", outcome: "lane_open", status: 401, layer: "http" },
  // Health, webhooks and robots.txt are outside the matcher (open by design; robots.ts answers `Disallow: /` itself).
  { id: "lane-unmatched-health", host: "next", actor: "anonymous", method: "GET", path: "/api/health", outcome: "unmatched", status: 200, layer: "http" },
  { id: "lane-unmatched-robots", host: "next", actor: "anonymous", method: "GET", path: "/robots.txt", outcome: "unmatched", status: 200, layer: "http" },
  { id: "lane-unmatched-webhook", host: "next", actor: "anonymous", method: "POST", path: "/api/webhook/clerk", outcome: "unmatched", layer: "http" },
  // Phase 12's routes on the lane (the Phase 13 merge onto dev): pages, the public CDN-cached tournament reads, the
  // admin console and its APIs, the invite link are gated like every other path; the socket-signed internal tournament
  // routes (INT-9/10/11) are HMAC-checked internal routes, open like /api/internal/revalidate.
  { id: "lane-anon-tournaments", host: "next", actor: "anonymous", method: "GET", path: "/tournaments", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-arena", host: "next", actor: "anonymous", method: "GET", path: "/t/weekend-blitz", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-arena-results", host: "next", actor: "anonymous", method: "GET", path: "/t/weekend-blitz/results", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-arena-join", host: "next", actor: "anonymous", method: "GET", path: "/t/weekend-blitz/join", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-legacy-tournament", host: "next", actor: "anonymous", method: "GET", path: "/tournament/cabcdefghijklmnopqrstuvwx", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-admin", host: "next", actor: "anonymous", method: "GET", path: "/admin", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-admin-tournaments", host: "next", actor: "anonymous", method: "GET", path: "/admin/tournaments", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-api-tournaments", host: "next", actor: "anonymous", method: "GET", path: "/api/tournaments", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-api-standings", host: "next", actor: "anonymous", method: "GET", path: "/api/tournaments/weekend-blitz/standings", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-api-invite", host: "next", actor: "anonymous", method: "GET", path: "/api/tournament-invites/ABCDEFGH", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-api-admin-health", host: "next", actor: "anonymous", method: "GET", path: "/api/admin/health", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-api-admin-activity", host: "next", actor: "anonymous", method: "GET", path: "/api/admin/activity", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-anon-api-legacy-tournament", host: "next", actor: "anonymous", method: "POST", path: "/api/tournament/join", outcome: "lane_404", status: 404, layer: "http" },
  { id: "lane-open-internal-schedule", host: "next", actor: "anonymous", method: "GET", path: "/api/internal/tournaments/schedule", outcome: "lane_open", status: 401, layer: "http" },
  { id: "lane-other-tournaments", host: "next", actor: "otherMember", method: "GET", path: "/tournaments", outcome: "lane_404", status: 404, layer: "unit" },
  { id: "lane-admin-admin", host: "next", actor: "admin", method: "GET", path: "/admin", outcome: "pass", layer: "unit" },
  { id: "www-anon-tournaments", host: "www", actor: "anonymous", method: "GET", path: "/tournaments", outcome: "pass", layer: "http" },
  { id: "www-anon-api-admin-health", host: "www", actor: "anonymous", method: "GET", path: "/api/admin/health", outcome: "pass", layer: "http" },
  // Signed-in members: only the allow-list (and admins) get through.
  { id: "lane-other-home", host: "next", actor: "otherMember", method: "GET", path: "/home", outcome: "lane_404", status: 404, layer: "e2e" },
  { id: "lane-other-me", host: "next", actor: "otherMember", method: "GET", path: "/api/me", outcome: "lane_404", status: 404, layer: "e2e" },
  { id: "lane-other-tomb", host: "next", actor: "otherMember", method: "POST", path: "/api/user/sync", outcome: "lane_404", status: 404, layer: "e2e" },
  { id: "lane-allowed-me", host: "next", actor: "allowListed", method: "GET", path: "/api/me", outcome: "pass", status: 200, layer: "e2e" },
  { id: "lane-allowed-home", host: "next", actor: "allowListed", method: "GET", path: "/home", outcome: "pass", status: 200, layer: "e2e" },
  { id: "lane-allowed-tomb", host: "next", actor: "allowListed", method: "POST", path: "/api/user/sync", outcome: "gone", status: 410, layer: "e2e" },
  // An allowed viewer still meets P1's cross-site refusal (step 4) on the lane (QA defect: the lane skipped it).
  // The probe is a mutation that cannot change anything even if the guard regressed: an empty body fails the endpoint's
  // schema (BlockBody needs a player) before any write, and nothing leaves the database (verify-1 tests F7; it was
  // /api/billing/refresh, which reads the payment provider and may write Clerk metadata of the shared test user).
  { id: "lane-allowed-cross-site", host: "next", actor: "allowListed", method: "POST", path: "/api/me/blocks", outcome: "pass", status: 403, crossSite: true, layer: "e2e" },
  { id: "lane-admin-me", host: "next", actor: "admin", method: "GET", path: "/api/me", outcome: "pass", layer: "unit" },
  { id: "lane-admin-home", host: "next", actor: "admin", method: "GET", path: "/home", outcome: "pass", layer: "unit" },
  // The gate never runs on the public hosts.
  { id: "www-anon-root", host: "www", actor: "anonymous", method: "GET", path: "/", outcome: "pass", status: 200, layer: "http" },
  { id: "www-anon-pricing", host: "www", actor: "anonymous", method: "GET", path: "/pricing", outcome: "pass", status: 200, layer: "http" },
  { id: "vercel-anon-pricing", host: "vercel", actor: "anonymous", method: "GET", path: "/pricing", outcome: "pass", status: 200, layer: "http" },
  { id: "www-other-me", host: "www", actor: "otherMember", method: "GET", path: "/api/me", outcome: "pass", status: 200, layer: "e2e" },
];

/** Session claims the unit rows use per actor (the gate reads `md.role` and the Clerk user id only). */
export const ACTOR_SESSIONS: Readonly<Record<LaunchEdgeActor, { userId: string | null; claims: { md?: unknown } | null }>> = {
  anonymous: { userId: null, claims: null },
  allowListed: { userId: "user_allowlisted01", claims: { md: { role: "USER", entitled: true } } },
  otherMember: { userId: "user_othermember02", claims: { md: { role: "USER", entitled: true } } },
  admin: { userId: "user_admin03", claims: { md: { role: "ADMIN", entitled: true } } },
};

/** PRELAUNCH_ALLOWLIST of the unit rows. */
export const UNIT_ALLOWLIST = "user_allowlisted01";
