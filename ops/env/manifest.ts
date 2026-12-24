/**
 * The environment manifest (phase-13 plan §7.9, §7.10, §11.1; interface check N10, R1, R2, R3, §7). The single list of
 * every environment variable Replay Chess reads: which service holds it, in which environments, whether it is a secret,
 * whether production requires it, and where its production value comes from. NEVER a value.
 *
 * Read by `apps/web/scripts/launch/check-env.ts` (the code scan, env files, the OCI examples, the Vercel names export),
 * by the launch preflight (P13-D3) and by `turbo.json`'s test (every name that can change a build is in `globalEnv`).
 * Data only: no env reads, no imports, so any script (web, worker, root) can import it.
 *
 * Services: `web` (Vercel), `socket` (the socket box: its env file also carries the compose/Caddy names), `worker` (the
 * worker VM), `ci` (GitHub Actions and the local test harness), `launch` (the owner's laptop running the launch and ops
 * scripts). Environments: `dev`, `production`, `preview-launch` (the Vercel preview `launch` behind next.playchess.tech,
 * plan §7.9 last paragraph). A name whose `environments` lacks `production` fails check-env in a production input.
 *
 * Rules (plan §7.9, consistency R-09):
 *   - One name per secret. The retired aliases (RETIRED_ALIASES) fail check-env wherever they appear: code, env files,
 *     the OCI examples, the Vercel names, turbo.json.
 *   - FORBIDDEN_IN_PRODUCTION and VALUE_RULES fail a production (and `launch` preview) input.
 *   - The coach LLM is OpenRouter (owner, 2026-11-17): one OPENROUTER_API_KEY per environment (dev, CI, prod web, prod
 *     worker), each with its own credit limit; models only by env. ANTHROPIC_API_KEY is retired.
 *   - Payments are provider-neutral (the billing provider is Polar since the provider move; DESIGN.md): every
 *     provider-specific name lives in PAYMENTS_PROVIDER_BLOCK below (entries, forbidden names, value rules); a provider
 *     change replaces that one block. BILLING_RETURN_ORIGIN and BILLING_PAYWALL are neutral and stay in the main list.
 */

export const ENV_SERVICES = ["web", "socket", "worker", "ci", "launch"] as const;
export type EnvService = (typeof ENV_SERVICES)[number];

export const ENV_ENVIRONMENTS = ["dev", "production", "preview-launch"] as const;
export type EnvEnvironment = (typeof ENV_ENVIRONMENTS)[number];

export type EnvKind = "secret" | "public";

export interface EnvEntry {
  /** The variable name, or a family label like `E2E_USER_<L>_EMAIL` when `pattern` is set. */
  readonly name: string;
  /** Matches every member of a family of names (test users); absent for a single name. */
  readonly pattern?: RegExp;
  readonly services: readonly EnvService[];
  readonly environments: readonly EnvEnvironment[];
  readonly kind: EnvKind;
  /** The services that must have it set in production (empty: optional there). */
  readonly requiredInProduction: readonly EnvService[];
  /** Where the production value comes from (or what it is for, for dev-only names). Never the value of a secret. */
  readonly source: string;
  /**
   * Can change a build or a cached task result, so turbo.json `globalEnv` must list it (AQ B-03: a cached build never
   * carries another environment's public keys). Default: true when a runtime service (web, socket, worker) reads it.
   */
  readonly turbo: boolean;
  /** Set for the entries of PAYMENTS_PROVIDER_BLOCK. */
  readonly provider?: string;
}

interface EntryOptions {
  envs?: readonly EnvEnvironment[];
  req?: readonly EnvService[];
  turbo?: boolean;
  pattern?: RegExp;
}

const ALL: readonly EnvEnvironment[] = ENV_ENVIRONMENTS;
const DEV: readonly EnvEnvironment[] = ["dev"];
const RUNTIME: readonly EnvService[] = ["web", "socket", "worker"];

function entry(name: string, services: readonly EnvService[], kind: EnvKind, source: string, o: EntryOptions = {}): EnvEntry {
  return {
    name,
    ...(o.pattern ? { pattern: o.pattern } : {}),
    services,
    environments: o.envs ?? ALL,
    kind,
    requiredInProduction: o.req ?? [],
    source,
    turbo: o.turbo ?? services.some((s) => RUNTIME.includes(s)),
  };
}
const sec = (name: string, services: readonly EnvService[], source: string, o?: EntryOptions) => entry(name, services, "secret", source, o);
const pub = (name: string, services: readonly EnvService[], source: string, o?: EntryOptions) => entry(name, services, "public", source, o);

// ── Internal HMAC key rings (interface check N10; CT/internal/auth.ts) ──────────────────────────────────────────────
/**
 * The real kid layout of `INTERNAL_API_SECRET` per holder: the first kid signs, the rest are accepted. A FRESH key per
 * kid in production (P3-Q16); each holder has only the keys it signs with or accepts. `ops` and `opswk` (the deploy
 * smoke and the signing CLI inside the containers) live only inside WS_ENV_FILE / WORKER_ENV_FILE, never on a laptop or
 * in a workflow in plain text. check-env compares the kids of a rendered file (kids only, never key material).
 */
export const INTERNAL_KID_LAYOUT = {
  /**
   * Vercel: signs socket calls with `web`, worker calls with `webwk`; accepts the worker's `wk` on its internal routes,
   * and the socket's `ws` on Phase 12's arena routes (INT-9 schedule, INT-10 pairings, INT-11a start, INT-11b finalize;
   * phase-12 owner-actions §2, added at the Phase 13 merge onto dev).
   */
  web: { signs: ["web", "webwk"], accepts: ["wk", "ws"] },
  /** Socket box: signs kicks with `ws`; accepts the web, the worker's emits/load probes and ops (broadcast, drain). */
  socket: { signs: ["ws"], accepts: ["web", "wk", "ops"] },
  /** Worker VM: signs emits with `wk`; accepts the socket's kick, the web's `webwk`, the deploy smoke's `opswk`. Never `web`/`ops`. */
  worker: { signs: ["wk"], accepts: ["ws", "webwk", "opswk"] },
} as const satisfies Record<"web" | "socket" | "worker", { signs: readonly string[]; accepts: readonly string[] }>;

/** Kids a worker ring must never hold (CT WORKER_FORBIDDEN_KIDS). */
export const WORKER_FORBIDDEN_KIDS_LAYOUT = ["web", "ops"] as const;

// ── Payments provider block: Polar ─────────────────────────────────────────────────────────────────────────────────
/**
 * Every payment-provider-specific name, forbidden name and value rule (the adapter reads them only in
 * apps/web/lib/billing/providers/polar/env.ts). Provider-neutral billing names (BILLING_RETURN_ORIGIN, BILLING_PAYWALL)
 * stay in the main list. A provider change replaces this whole block (and nothing else in this file).
 */
export const PAYMENTS_PROVIDER_BLOCK = {
  provider: "polar",
  entries: [
    sec("POLAR_ACCESS_TOKEN", ["web", "launch"], "Polar production organization access token, app scopes only (checkouts:write, customers:write, subscriptions:write, orders:read, refunds:write, customer_sessions:write); the launch preview and dev hold a sandbox token", { req: ["web"] }),
    pub("POLAR_SERVER", ["web", "launch"], "production in production (the adapter refuses sandbox there and production anywhere else); sandbox on dev and the launch preview", { req: ["web"] }),
    sec("POLAR_WEBHOOK_SECRET", ["web"], "the secret of the production webhook endpoint https://www.playchess.tech/api/webhook/billing (Standard Webhooks)", { req: ["web"] }),
    sec("POLAR_WEBHOOK_SECRET_PREVIOUS", ["web"], "optional: the previous endpoint secret, accepted during a rotation only (docs/runbooks/rotate-secrets.md)"),
    pub("POLAR_PRODUCT_ID_MONTHLY", ["web", "launch"], "production product id: US$5.00 every month, 7-day trial", { req: ["web"] }),
    pub("POLAR_PRODUCT_ID_YEARLY", ["web", "launch"], "production product id: US$50.00 every year, 7-day trial", { req: ["web"] }),
    pub("POLAR_PRODUCT_ID_LIFETIME", ["web", "launch"], "production product id: US$200.00 one-time", { req: ["web"] }),
    pub("POLAR_API_BASE_URL", ["web", "ci"], "test builds only: the upstream mock's /polar base (refused unless APP_ENV=test, loopback only)", { envs: DEV }),
    sec("POLAR_SETUP_TOKEN", ["launch"], "scripts/billing/polar-setup.ts: a sandbox setup token (products, webhooks, organizations scopes); never the app token", { envs: DEV, turbo: false }),
    pub("POLAR_SETUP_HOST", ["launch"], "scripts/billing/polar-setup.ts: the sandbox API host only (the script refuses any other)", { envs: DEV, turbo: false }),
    sec("POLAR_PREFLIGHT_READ_TOKEN", ["launch"], "optional: a read-only token (products:read, webhooks:read, organizations:read) for preflight P6's live reads; absent = manual ticks", { envs: ["production"] }),
  ] as readonly EnvEntry[],
  forbiddenInProduction: {
    POLAR_API_BASE_URL: "test builds only: points the billing adapter at the local fake",
  } as Readonly<Record<string, string>>,
  valueRules: [
    {
      name: "POLAR_SERVER",
      environments: ["production"],
      refused: ["sandbox"],
      reason: "production takes live payments (the adapter refuses a sandbox server in a production app; the launch preview keeps sandbox)",
    },
  ] as readonly ValueRule[],
} as const;

export interface ValueRule {
  readonly name: string;
  readonly environments: readonly EnvEnvironment[];
  /** Values refused (compared after trim, case-insensitive). check-env never prints the value, only the name and rule. */
  readonly refused: readonly string[];
  readonly reason: string;
}

// ── The manifest ────────────────────────────────────────────────────────────────────────────────────────────────────
const MAIN_ENTRIES: readonly EnvEntry[] = [
  // Platform and runtime
  pub("NODE_ENV", ["web", "socket", "worker", "ci"], "set by Next.js and docker-compose (production)"),
  pub("APP_ENV", ["web", "socket", "worker"], "production | dev (P1 lib/env.ts; socket and worker boot guards)", { req: ["web", "socket", "worker"] }),
  pub("NEXT_PUBLIC_APP_ENV", ["web"], "production (inlined at build; flagEnv fails closed to production)", { req: ["web"] }),
  pub("PORT", ["socket", "worker", "ci"], "docker-compose (3002 socket, 3003 worker); never in the env file"),
  pub("LOG_LEVEL", ["socket", "worker"], "info (optional)"),
  pub("VERCEL", ["web"], "Vercel system variable (set by the platform)"),
  pub("VERCEL_ENV", ["web"], "Vercel system variable (set by the platform)"),
  pub("VERCEL_PROJECT_PRODUCTION_URL", ["web"], "Vercel system variable (set by the platform; the billing env guard refuses a sandbox server on the production domain)"),
  pub("VERCEL_GIT_COMMIT_SHA", ["web"], "Vercel system variable (the build id; Sentry release web@<sha>)"),
  pub("NEXT_PUBLIC_VERCEL_ENV", ["web"], "Vercel system variable (exposed to the client)"),
  pub("NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA", ["web"], "Vercel system variable (the client build id)"),
  pub("NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL", ["web"], "Vercel system variable"),
  pub("VERCEL_WEB_ANALYTICS", ["web"], "1 when Vercel Web Analytics is enabled on the project (optional)"),

  // Databases (Neon production; local Docker Postgres in tests)
  sec("DATABASE_URL", ["web", "socket", "launch", "ci"], "Neon production pooled: replay_app (web), replay_realtime with pgbouncer=true&connection_limit=3&pool_timeout=10&connect_timeout=15 (socket)", { req: ["web", "socket"] }),
  sec("DIRECT_URL", ["launch", "ci"], "Neon direct endpoint (Prisma directUrl: migrate, backfills); never on Vercel or the boxes"),
  sec("WORKER_DATABASE_URL", ["worker", "ci"], "Neon production pooled, role replay_worker", { req: ["worker"] }),
  sec("BACKUP_DATABASE_URL", ["worker"], "Neon production DIRECT endpoint, role replay_backup (read-only dump role)", { req: ["worker"] }),
  sec("OLD_DIRECT_URL", ["launch"], "the old production database (project shy-morning-50748774), read-only, during the window only", { envs: ["production"] }),
  sec("PROD_DIRECT_URL", ["launch", "ci"], "GitHub environment `production`: Neon production owner, direct (migrate deploy, grants)", { envs: ["production"] }),
  sec("OLD_PROD_DATABASE_URL", ["launch"], "dev content seed only (packages/db prisma/seed-content.ts read source)", { envs: DEV }),
  sec("PERSONA_SESSION_DATABASE_URL", ["ci"], "dev persona session helper (scripts/dev/p05-session.ts)", { envs: DEV }),
  sec("TEST_DATABASE_URL", ["ci"], "local Docker Postgres for int tests", { envs: DEV }),
  sec("TEST_REALTIME_DATABASE_URL", ["ci"], "local Docker Postgres, role replay_realtime", { envs: DEV }),
  sec("TEST_APP_DATABASE_URL", ["ci"], "local Docker Postgres, role replay_app", { envs: DEV }),
  sec("TEST_WORKER_DATABASE_URL", ["ci"], "local Docker Postgres, role replay_worker", { envs: DEV }),
  sec("TEST_BACKUP_DATABASE_URL", ["ci"], "local Docker Postgres, role replay_backup (backup tests)", { envs: DEV }),
  pub("INT_DEFER_SEEDED", ["ci"], "1 = the int suites that need the perf-archive seed skip (ci.yml runs them after the seed)", { envs: DEV }),
  pub("NEXT_WEBPACK_CACHE", ["ci"], "off = next build without the persistent webpack cache (the GitHub workflows; never restored there)", { envs: DEV }),
  sec("SHADOW_DATABASE_URL", ["ci"], "Prisma drift check shadow database (scripts/db/check-drift.ts)", { envs: DEV }),
  sec("E2E_SOCKET_DATABASE_URL", ["ci"], "e2e harness: the socket's local database", { envs: DEV }),
  sec("E2E_WORKER_DATABASE_URL", ["ci"], "e2e harness: the worker's local database", { envs: DEV }),
  pub("DEV_DB_HOSTS", ["ci"], "dev database host allow-list for seeds and e2e fixtures", { envs: DEV }),
  pub("BACKFILL_ALLOWED_HOSTS", ["launch", "ci"], "exact database host names a backfill may write (the production pooled+direct hosts in the window)"),
  pub("LAUNCH_ALLOWED_HOSTS", ["launch"], "exact database/API host names the launch scripts may touch (P13 guard)"),
  pub("LAUNCH_LIVE_READS", ["launch"], "1 = the owner allows live reads (url-parity inventory --live); never in CI"),
  pub("POSTHOG_CAPTURE_HOST", ["launch"], "save-session.ts --mark-synthetic: PostHog ingestion host (default https://us.i.posthog.com; loopback in tests)"),
  pub("CLAIMS_BACKFILL_CONFIRM", ["launch"], "typed confirmation for sync-clerk-claims --apply on production"),

  // Clerk (instance t0wy2xb4vvpw, Path T)
  sec("CLERK_SECRET_KEY", ["web", "launch"], "Clerk production instance: a fresh sk_live_ key created for replay-chess (§11.2)", { req: ["web"] }),
  pub("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", ["web"], "Clerk production instance pk_live_", { req: ["web"] }),
  sec("CLERK_WEBHOOK_SIGNING_SECRET", ["web"], "Clerk production webhook endpoint (§7.3); the launch preview: the rehearsal endpoint", { req: ["web"] }),
  pub("NEXT_PUBLIC_CLERK_SIGN_IN_URL", ["web"], "/sign-in (read by the Clerk SDK)", { req: ["web"] }),
  pub("NEXT_PUBLIC_CLERK_SIGN_UP_URL", ["web"], "/sign-up (read by the Clerk SDK)", { req: ["web"] }),
  pub("NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL", ["web"], "/home", { req: ["web"] }),
  pub("NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL", ["web"], "/onboarding", { req: ["web"] }),
  pub("NEXT_PUBLIC_AUTH_APPLE", ["web"], "off (P11 §7.9)", { req: ["web"] }),

  // Billing (provider-neutral; provider names are in PAYMENTS_PROVIDER_BLOCK)
  pub("BILLING_PAYWALL", ["web", "worker"], "on", { req: ["web"] }),
  pub("BILLING_RETURN_ORIGIN", ["web"], "https://www.playchess.tech (only its origin is used: checkout success/return and portal return URLs; the launch preview: next.)", { req: ["web"] }),
  pub("PAUSE_MODE", ["web"], "P10 membership pause mode (optional)"),

  // Internal auth (N10)
  sec("INTERNAL_API_SECRET", ["web", "socket", "worker", "launch", "ci"], "key ring kid:base64[,…], first signs; a fresh key per kid, laid out per INTERNAL_KID_LAYOUT", { req: ["web", "socket", "worker"] }),
  sec("SOCKET_TOKEN_SECRET", ["web", "socket"], "user-token ring kid:base64[,…] (web signs, socket verifies); fresh, never shared with INTERNAL_API_SECRET (ARCH X16)", { req: ["web", "socket"] }),
  sec("LEGACY_INTERNAL_API_SECRET", ["socket"], "v1 protocol transition only (dev)", { envs: DEV }),
  sec("CRON_SECRET", ["web"], "fresh; Vercel cron bearer for /api/cron/daily", { req: ["web"] }),

  // Public URLs and hosts
  pub("NEXT_PUBLIC_WEBSOCKET_URL", ["web"], "wss://ws-chess.playchess.tech (the launch preview: wss://ws-next.playchess.tech)", { req: ["web"] }),
  pub("ANALYSIS_WORKER_URL", ["web", "socket", "launch"], "web: https://ws-chess.playchess.tech (Caddy route); socket: http://10.42.0.30:3003 (VCN)", { req: ["web", "socket"] }),
  pub("WS_INTERNAL_URL", ["worker", "ci"], "http://$WS_PRIVATE_IP:3002 (VCN)", { req: ["worker"] }),
  pub("WEB_APP_URL", ["socket", "worker"], "https://www.playchess.tech", { req: ["socket", "worker"] }),
  pub("ALLOWED_ORIGINS", ["socket"], "https://www.playchess.tech,https://playchess.tech,https://next.playchess.tech (drop next at T+30 d)", { req: ["socket"] }),
  pub("PROTOCOL_V1", ["socket"], "off", { req: ["socket"] }),
  pub("NEXT_PUBLIC_SITE_URL", ["web"], "https://www.playchess.tech (the launch preview: https://next.playchess.tech)", { req: ["web"] }),
  pub("NEXT_PUBLIC_MEDIA_URL", ["web", "launch"], "https://media.playchess.tech (after media:upload)", { req: ["web"] }),
  pub("PUZZLE_SHARD_BASE_URL", ["web"], "https://media.playchess.tech/puzzles (after the shard upload, P5 D-17)", { req: ["web"] }),
  pub("PUZZLES_VERSION", ["web", "ci"], "the puzzle shard version (optional; the build's default)"),
  pub("NEXT_PUBLIC_ENGINE_BASE_URL", ["web"], "browser engine asset base (optional; default the media host)"),
  pub("NEXT_PUBLIC_STATUS_URL", ["web"], "https://status.playchess.tech", { req: ["web"] }),
  pub("CANONICAL_HOST", ["web"], "www.playchess.tech (default; P13 non-canonical noindex)"),
  pub("PRELAUNCH_HOST", ["web"], "next.playchess.tech (default; P13 prelaunch gate)"),
  pub("PRELAUNCH_ALLOWLIST", ["web"], "comma list of Clerk user ids; the `launch` preview only", { envs: ["dev", "preview-launch"] }),

  // Phase 12: tournaments and admin (phase-12 owner-actions §2; added by the Phase 13 merge onto dev). Required in
  // production by the `full` variant (tournaments-v3 rolls out with the launch switch).
  sec("TOURNAMENT_INVITE_SECRET", ["web"], "fresh per environment, at least 32 characters (the inviter-tag HMAC key, P12 §7.10)", { req: ["web"] }),
  pub("TOURNAMENT_MAX_PLAYERS", ["web"], "the arena cap ADM-8 enforces: 64 (default); 256 only after O12-15's k6 run"),
  pub("ADMIN_HEALTH_TIMEOUT_MS", ["web"], "ADM-11's per-box timeout, 100-8,000 (optional; default 2,000)"),
  pub("TOURNAMENT_ENGINE", ["socket"], "on (the arena engine; turn on only after M12, the role scripts and B7; off = legacy tournaments only)", { req: ["socket"] }),
  pub("TOURNAMENT_PAIR_TICK_MS", ["socket"], "the arena pairing tick (optional; the socket's default)"),
  pub("TOURNAMENT_PAIR_BATCH", ["socket"], "pairs per INT-10 call, 1-8 (optional; the socket's default)"),
  pub("TOURNAMENT_RESYNC_MS", ["socket"], "the schedule re-sync period from INT-9 (optional; the socket's default)"),
  pub("TOURNAMENT_POOL_GRACE_MS", ["socket"], "how long a search survives its searcher's last socket (optional; the socket's default)"),

  // Phase 13 switches (interface check R1, §7)
  pub("NEXT_PUBLIC_LAUNCH_EDGE", ["web"], "on (deploy-scoped: middleware launch rules, legacy SW eviction, storage migration, production flag defaults)", { req: ["web"] }),
  pub("RC_LAUNCH_VARIANT", ["web"], "unset: the build reads launch/variant.json (config/build/launch-variant.mjs); set only to override the launch variant of one build (full | early | launch-a)"),
  pub("CSP_ENFORCE", ["web"], "unset at launch (report-only CSP); on at T+7 d once the report-only week is clean (config/build/csp.mjs, P13-D31)"),
  pub("CSP_REPORT_URI", ["web"], "the Sentry project's security (CSP report) endpoint URL: required for the report-only CSP (without it no CSP header is sent until CSP_ENFORCE=on)", { req: ["web"] }),
  pub("OPS_FRESHNESS", ["web"], "on (daily opsFreshness cron task)", { req: ["web"] }),

  // Socket server
  pub("JOURNAL_DIR", ["socket"], "docker-compose (/data/journal); never in the env file"),
  pub("CHECKPOINT_PLIES", ["socket"], "P2 default (optional)"),
  pub("CHECKPOINT_MAX_AGE_MS", ["socket"], "P2 default (optional)"),
  pub("GRACE_MS", ["socket"], "P2 default (optional)"),
  pub("FIRST_MOVE_MS", ["socket"], "P2 default (optional)"),
  pub("REMATCH_MS", ["socket"], "P2 default (optional)"),
  pub("RESUME_MAX_WAIT_MS", ["socket"], "P2 default (optional)"),
  pub("DRAIN_NOTICE_SECONDS", ["socket"], "P2 drain notice (optional)"),
  pub("TRUST_PROXY", ["socket"], "Caddy in front (optional)"),
  pub("RATINGS_APPLY", ["socket"], "P9 rating application switch (optional)"),
  pub("TIMING_PROFILE", ["socket", "ci"], "test hook (fast timers); refused unless APP_ENV=test", { envs: DEV }),

  // OCI compose and Caddy (read by docker compose / Caddy from the box's env file, not by node)
  pub("WS_HOST", ["socket"], "ws-chess.playchess.tech (Caddy site address)", { req: ["socket"], turbo: false }),
  pub("WS_ALT_HOST", ["socket"], "ws-next.playchess.tech during rehearsals (optional Caddy second address)", { turbo: false }),
  pub("WS_PRIVATE_BIND", ["socket"], "the socket's private VCN address the worker reaches (compose port bind)", { turbo: false }),
  pub("WORKER_UPSTREAM", ["socket"], "10.42.0.30:3003 in production (dev: analysis-worker:3003); unset = worker routes 404", { req: ["socket"], turbo: false }),
  pub("COMPOSE_PROFILES", ["socket"], "`worker` on the dev box only; empty in production", { turbo: false }),
  pub("WS_IMAGE", ["socket"], "socket image tag (deploy-oci.yml writes it)", { turbo: false }),
  pub("CADDYFILE_SHA", ["socket"], "sha256 of the deployed Caddyfile (deploy-oci.yml writes it; a change recreates Caddy)", { turbo: false }),
  pub("WORKER_IMAGE", ["socket", "worker"], "worker image tag (deploy-oci.yml writes it)", { turbo: false }),

  // Analysis worker
  pub("WORKER_ID", ["worker"], "prod-worker (set by deploy/oci/worker/docker-compose.yml, not the env file)"),
  pub("LAG_PAUSE_MS", ["worker"], "set by deploy/oci/worker/docker-compose.yml, not the env file (separate box)"),
  pub("ENGINE", ["worker", "ci"], "stockfish (fake is a test hook: refused unless APP_ENV=test)"),
  pub("ENGINE_PATH", ["worker", "ci"], "docker-compose (/usr/local/bin/stockfish)"),
  pub("ENGINE_THREADS", ["worker"], "1 (frozen profile sf18-v1)"),
  pub("ENGINE_HASH_MB", ["worker"], "256 (frozen profile sf18-v1)"),
  pub("ENGINE_PROFILE", ["worker"], "sf18-v1 (optional; must equal the frozen profile)"),
  pub("ENGINE_INTERACTIVE_NODES_DEFAULT", ["worker"], "P7 interactive engine (optional)"),
  pub("ENGINE_INTERACTIVE_NODES_MAX", ["worker"], "P7 interactive engine (optional)"),
  pub("ENGINE_INTERACTIVE_IDLE_MS", ["worker"], "P7 interactive engine (optional)"),
  pub("EVAL_CACHE", ["worker"], "P3 eval cache switch (optional)"),
  pub("EVAL_CACHE_PATH", ["worker"], "P3 eval cache volume path (optional)"),
  pub("EVAL_CACHE_SEED_URL", ["worker"], "P3 eval cache seed (optional)"),
  pub("EVAL_CACHE_MAX_GB", ["worker"], "P3 eval cache cap (optional)"),
  pub("WORKER_FAULT", ["worker", "ci"], "test hook; refused unless APP_ENV is dev or test", { envs: DEV }),
  pub("IMPORT_FAULTS_ALLOWED", ["worker", "ci"], "provider fault table test hook; refused with APP_ENV=production", { envs: DEV }),
  pub("IMPORT_WINDOW_MONTHS", ["worker"], "P4 default (optional)"),
  pub("IMPORT_MAX_GAMES", ["worker"], "P4 default (optional)"),
  pub("IMPORT_ANALYSE_EAGER", ["worker", "launch"], "P4 default (optional)"),
  pub("IMPORT_ANALYSE_EAGER_TRIAL", ["worker", "launch"], "P4 default (optional)"),
  pub("IMPORT_ANALYSE_CAP", ["web", "worker"], "P4 budget (optional)"),
  pub("IMPORT_BACKLOG_SPREAD_DAYS", ["web", "worker"], "P4 budget (optional)"),
  pub("IMPORT_PAUSED", ["worker"], "P4 kill switch (optional)"),
  pub("BANK_EXTRACT_ENABLED", ["worker"], "true (P5 kill switch)", { req: ["worker"] }),
  pub("BANK_LINE_NODES", ["worker"], "P5 default (optional)"),
  pub("WEAKNESS_JOBS_ENABLED", ["worker"], "true (false under Launch A; P6 kill switch)", { req: ["worker"] }),
  pub("WEAKNESS_ANALYSE_CAP", ["worker"], "P6 default (optional)"),
  pub("WEAKNESS_ANALYSE_CAP_TRIAL", ["worker"], "P6 default (optional)"),
  pub("WEAKNESS_DEBOUNCE_SEC", ["worker"], "P6 default (optional)"),
  pub("WEAKNESS_HEAL_MAX_ROWS", ["worker"], "P6 default (optional)"),
  pub("WEAKNESS_LINES_BUDGET_MS", ["worker"], "P6 default (optional)"),
  pub("WEAKNESS_SEED_FREEZE", ["worker", "ci"], "test hook; refused with APP_ENV=production", { envs: DEV }),
  pub("ANALYSIS_SECONDS_PER_GAME", ["web"], "P6 ETA estimate (optional)"),
  pub("ANALYSIS_LANES", ["web"], "P6 ETA estimate (optional)"),
  pub("REVIEW_LLM_TEXT", ["worker"], "on (P7 kill switch: review text by the LLM)", { req: ["worker"] }),
  pub("NOTIFY_SENDING", ["worker"], "P10 notification sending switch (optional)"),
  pub("REMINDER_MAX_RUNS_PER_DAY", ["worker"], "P10 default (optional)"),
  pub("EMAIL_TRANSPORT", ["worker"], "resend (P10)", { req: ["worker"] }),
  sec("CLOUDFLARE_PURGE_TOKEN", ["worker"], "Cloudflare cache purge token scoped to the media zone (optional)"),

  // Backup (P13 §7.6, interface check §7)
  pub("BACKUP_ENABLED", ["worker"], "true in production (false during rehearsals)", { req: ["worker"] }),
  pub("BACKUP_AGE_RECIPIENT", ["worker"], "age1… public key; the private key stays offline with the owner", { req: ["worker"] }),
  pub("BACKUP_PG_DUMP_CMD", ["worker", "ci"], "pg_dump (default; locally a docker exec wrapper)"),
  pub("BACKUP_PG_RESTORE_CMD", ["worker", "ci"], "pg_restore (default; locally a docker exec wrapper)"),
  pub("BACKUP_PREFIX", ["worker"], "neon/production (default; dev: neon/dev)"),
  pub("R2_BACKUP_BUCKET", ["worker"], "replay-backups", { req: ["worker"] }),
  sec("R2_BACKUP_ACCESS_KEY_ID", ["worker"], "R2 token scoped to replay-backups (Object R/W)", { req: ["worker"] }),
  sec("R2_BACKUP_SECRET_ACCESS_KEY", ["worker"], "R2 token scoped to replay-backups (Object R/W)", { req: ["worker"] }),
  pub("R2_BACKUP_ENDPOINT", ["worker", "ci"], "https://<R2 account id>.r2.cloudflarestorage.com (tests: the local S3 fake)", { req: ["worker"] }),

  // R2 (P10; one scoped token per bucket, ARCH §1.12.2)
  pub("R2_ACCOUNT_ID", ["web", "worker", "launch"], "Cloudflare account id (replaychess007)", { req: ["web", "worker"] }),
  sec("R2_ACCESS_KEY_ID", ["web", "worker", "launch"], "R2 token for the service's buckets", { req: ["web", "worker"] }),
  sec("R2_SECRET_ACCESS_KEY", ["web", "worker", "launch"], "R2 token for the service's buckets", { req: ["web", "worker"] }),
  pub("R2_BUCKET", ["web", "worker", "launch"], "replay-chess-media (production)", { req: ["web", "worker"] }),
  pub("R2_PRIVATE_BUCKET", ["web", "worker"], "the private bucket (uploads, exports)", { req: ["web", "worker"] }),
  pub("R2_ENDPOINT", ["web", "worker", "ci"], "the local S3 fake only; refused with APP_ENV=production", { envs: DEV }),
  pub("ENGINE_CORS_ORIGINS", ["launch"], "origins for scripts/upload-engine-r2.mjs (CORS rule of the engine bucket)"),

  // Coach LLM: OpenRouter (owner, 2026-11-17; interface check R2)
  sec("OPENROUTER_API_KEY", ["web", "worker", "ci"], "OpenRouter key per environment (dev, CI, prod web, prod worker), each with its own credit limit", { req: ["web", "worker"] }),
  pub("OPENROUTER_BASE_URL", ["web", "worker", "ci"], "the local OpenRouter fake only (tests)", { envs: DEV }),
  pub("COACH_LLM_PROVIDER", ["web", "worker", "ci"], "openrouter (mock is refused in production)", { req: ["web", "worker"] }),
  pub("COACH_CHAT_MODEL", ["web"], "any OpenRouter model id (env only, never hard-coded)", { req: ["web"] }),
  pub("COACH_TEXT_MODEL", ["web", "worker"], "any OpenRouter model id (env only, never hard-coded)", { req: ["web", "worker"] }),
  pub("COACH_CHAT_FALLBACK_MODELS", ["web"], "comma list of OpenRouter model ids (optional)"),
  pub("COACH_TEXT_FALLBACK_MODELS", ["web", "worker"], "comma list of OpenRouter model ids (optional)"),
  pub("COACH_OPENROUTER_PROVIDER_PREFS", ["web", "worker"], "OpenRouter provider routing JSON (optional)"),
  pub("COACH_AI_PERMISSION", ["web", "worker"], "who must allow the AI coach first: native (default) | everyone (optional; docs/native R16)"),
  pub("COACH_MODEL_PRICES", ["web", "worker"], "per-model prices JSON for the cost meter (optional)"),
  pub("COACH_EFFORT", ["web"], "chat reasoning effort (optional)"),
  pub("COACH_TEXT_EFFORT", ["web", "worker"], "review-text reasoning effort (optional)"),
  pub("COACH_TEXT_REASONING_TOKENS", ["worker"], "review-text reasoning token budget (optional)"),
  // Dev fix rounds 7-11 (coach engine lane; added by the Phase 13 merge onto dev)
  pub("COACH_ENGINE_TIMEOUT_MS", ["web"], "the web's whole budget for one coach engine call, 1,000-15,000 (optional; default 5,000)"),
  pub("COACH_WHATIF_NODES", ["web"], "nodes a coach what-if asks the worker for (optional; default 100,000, clamped to the contract)"),
  pub("COACH_PROMPT_CACHE", ["web", "worker"], "prompt cache switch (optional)"),
  pub("COACH_SYSTEM_CACHE_TTL", ["web"], "5m (P7, F-LLM-2)"),
  pub("COACH_MAX_TOKENS", ["web"], "chat answer token cap (optional)"),
  pub("COACH_DAILY_BUDGET_FLOOR_USD", ["web", "worker"], "5 (breaker floor, P7 D6)", { req: ["web", "worker"] }),
  pub("COACH_BUDGET_PER_MEMBER_USD", ["web", "worker"], "0.08 (breaker per member, P7 D6)", { req: ["web", "worker"] }),
  pub("COACH_DAILY_BUDGET_MAX_USD", ["web", "worker"], "breaker ceiling, owner's choice (optional)"),
  pub("COACH_LIMIT_BURST", ["web"], "CT/limits.ts default (optional)"),
  pub("COACH_LIMIT_MEMBER_DAY", ["web"], "CT/limits.ts default (optional)"),
  pub("COACH_LIMIT_MEMBER_MONTH", ["web"], "CT/limits.ts default (optional)"),
  pub("COACH_LIMIT_MEMBER_COST_MICRO_USD", ["web"], "CT/limits.ts default (optional)"),
  pub("COACH_LIMIT_TRIAL_DAY", ["web"], "CT/limits.ts default (optional)"),
  pub("COACH_LIMIT_TRIAL_TOTAL", ["web"], "CT/limits.ts default (optional)"),
  pub("COACH_LIMIT_TRIAL_COST_MICRO_USD", ["web"], "CT/limits.ts default (optional)"),
  pub("COACH_LIMIT_REVIEW_TEXT_DAY", ["web", "worker"], "CT/limits.ts default (optional)"),
  pub("COACH_LIMIT_REVIEW_TEXT_MONTH", ["web", "worker"], "CT/limits.ts default (optional)"),
  pub("COACH_LIMIT_REVIEW_TEXT_COST_MICRO_USD", ["web", "worker"], "CT/limits.ts default (optional)"),

  // Peppers, cookies, account data (fresh per environment; HASH_PEPPER is never rotated)
  sec("SIGNED_COOKIE_SECRET", ["web"], "fresh", { req: ["web"] }),
  sec("HASH_PEPPER", ["web", "worker", "launch"], "fresh; never rotated (rotation forgets every trial, P4)", { req: ["web", "worker"] }),
  sec("RATE_LIMIT_IP_PEPPER", ["web"], "fresh", { req: ["web"] }),
  sec("ACCOUNT_DATA_KEYS", ["web", "worker"], "P10 sealing key ring kid:base64[,…]", { req: ["web", "worker"] }),
  sec("UNSUBSCRIBE_SECRET", ["web", "worker"], "fresh (P10)", { req: ["web", "worker"] }),
  sec("PUSH_CLICK_SECRET", ["web", "worker"], "fresh (P10)", { req: ["web", "worker"] }),
  sec("SCRAPER_API_KEY", ["web"], "scraper API key for the public data API (optional)"),

  // Upstream providers (P4)
  pub("LICHESS_CLIENT_ID", ["web"], "playchess.tech (P4 D4-20)", { req: ["web"] }),
  pub("CHESSCOM_API_BASE", ["web", "worker", "ci"], "the upstream mock in tests; unset in production (the real API)", { envs: DEV }),
  pub("LICHESS_BASE_URL", ["web", "worker", "ci"], "the upstream mock in tests; unset in production (the real API)", { envs: DEV }),
  pub("UPSTREAM_CONTACT", ["web", "worker"], "contact string in the upstream User-Agent (optional)"),

  // Email (P10/P11)
  sec("RESEND_API_KEY", ["web", "worker", "launch"], "Resend production key (domain playchess.tech); launch: scripts/launch/announce.ts --send", { req: ["web", "worker"] }),
  pub("EMAIL_FROM", ["web", "worker", "launch"], "ReplayChess <hello@playchess.tech>", { req: ["web", "worker"] }),
  pub("SUPPORT_INBOX", ["web"], "hello@playchess.tech", { req: ["web"] }),
  pub("CONTACT_EMAIL_DRY_RUN", ["web", "ci"], "test hook: the contact form never sends", { envs: DEV }),

  // Web push (P10)
  pub("NEXT_PUBLIC_VAPID_PUBLIC_KEY", ["web"], "fresh VAPID pair, public half", { req: ["web"] }),
  pub("VAPID_PUBLIC_KEY", ["worker"], "fresh VAPID pair, public half", { req: ["worker"] }),
  sec("VAPID_PRIVATE_KEY", ["worker", "ci"], "fresh VAPID pair, private half", { req: ["worker"] }),
  pub("VAPID_SUBJECT", ["worker"], "mailto:hello@playchess.tech", { req: ["worker"] }),

  // The native apps (docs/native R2, R8, R9, R10; all optional: unset = that part is off)
  pub("NATIVE_APP_IDS", ["web"], "comma list of the bundle ids and applicationIds whose push tokens are accepted, e.g. tech.playchess.app (optional; unset: POST /api/me/push-devices answers 503)"),
  pub("IOS_APP_ID", ["web"], "<Apple team id>.tech.playchess.app: apple-app-site-association (optional; unset: 404)"),
  pub("IOS_APP_STORE_ID", ["web"], "the numeric App Store id, for the store link of the update notice (optional)"),
  pub("ANDROID_PACKAGE", ["web"], "tech.playchess.app: assetlinks.json and the Play store link (optional; unset: 404)"),
  pub("ANDROID_CERT_SHA256", ["web"], "comma list of signing certificate SHA-256 fingerprints: Play's app signing key and the upload key (optional; unset: assetlinks.json is 404)"),
  pub("NATIVE_IOS_MIN_VERSION", ["web"], "oldest iOS app version served, x.y.z (optional; unset: no check; Edge Config `clients` wins)"),
  pub("NATIVE_IOS_LATEST_VERSION", ["web"], "newest iOS app version, x.y.z (optional)"),
  pub("NATIVE_ANDROID_MIN_VERSION", ["web"], "oldest Android app version served, x.y.z (optional; unset: no check; Edge Config `clients` wins)"),
  pub("NATIVE_ANDROID_LATEST_VERSION", ["web"], "newest Android app version, x.y.z (optional)"),
  pub("APNS_KEY_ID", ["worker"], "the APNs auth key's id (Apple Developer, Keys; optional with the next two: all three or none)"),
  pub("APNS_TEAM_ID", ["worker"], "the Apple team id"),
  sec("APNS_PRIVATE_KEY", ["worker"], "the APNs auth key (.p8), PEM with \\n for newlines, or base64 of the file"),
  pub("FCM_PROJECT_ID", ["worker"], "the Firebase project id (optional with the next two: all three or none)"),
  pub("FCM_CLIENT_EMAIL", ["worker"], "the Firebase service account's client_email (role: Firebase Cloud Messaging API Admin)"),
  sec("FCM_PRIVATE_KEY", ["worker"], "the service account's private_key, PEM with \\n for newlines, or base64"),

  // Purchases in the native apps (apps/web/lib/billing/stores/config.ts reads them; docs/runbooks/store-billing.md)
  pub("BILLING_STORE_PURCHASES", ["web"], "on: the server takes App Store and Google Play purchases (optional; default off: the web's billing alone)"),
  pub("APP_STORE_BUNDLE_ID", ["web"], "tech.playchess.app (optional; unset: App Store purchases answer 503)"),
  pub("APP_STORE_APPLE_ID", ["web"], "the app's numeric Apple ID (App Store Connect, App Information); production notifications are refused without it"),
  pub("APP_STORE_PRODUCT_ID_MONTHLY", ["web"], "App Store product id of the monthly subscription"),
  pub("APP_STORE_PRODUCT_ID_YEARLY", ["web"], "App Store product id of the yearly subscription"),
  pub("APP_STORE_PRODUCT_ID_LIFETIME", ["web"], "App Store product id of the non-consumable lifetime purchase"),
  pub("APP_STORE_ISSUER_ID", ["web"], "App Store Server API issuer id (optional with the next two: all three or none)"),
  pub("APP_STORE_KEY_ID", ["web"], "the In-App Purchase key's id (Users and Access, Integrations, In-App Purchase)"),
  sec("APP_STORE_PRIVATE_KEY", ["web"], "that key's .p8 file, PEM with \\n for newlines, or base64 of the file"),
  pub("GOOGLE_PLAY_PACKAGE_NAME", ["web"], "tech.playchess.app (optional; unset: Google Play purchases answer 503)"),
  pub("GOOGLE_PLAY_PRODUCT_ID_MONTHLY", ["web"], "Play subscription of the monthly plan, productId or productId:basePlanId"),
  pub("GOOGLE_PLAY_PRODUCT_ID_YEARLY", ["web"], "Play subscription of the yearly plan, productId or productId:basePlanId"),
  pub("GOOGLE_PLAY_PRODUCT_ID_LIFETIME", ["web"], "Play one-time product of the lifetime purchase"),
  sec("GOOGLE_PLAY_SERVICE_ACCOUNT", ["web"], "JSON key (or its base64) of the service account with access to the app's orders and subscriptions in Play Console"),
  pub("GOOGLE_PLAY_PUBSUB_AUDIENCE", ["web"], "the audience set on the Pub/Sub push subscription (optional with the next one: both or none)"),
  pub("GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT", ["web"], "the service account e-mail the Pub/Sub push subscription signs with"),
  pub("IAP_SANDBOX_USER_REFS", ["web"], "production only: comma list of users.referenceId whose sandbox purchases count (App Review, TestFlight testers; optional)"),
  pub("APPLE_SIGNIN_CLIENT_ID", ["web"], "tech.playchess.app: revokes Sign in with Apple when an account is deleted (optional with the next three: all four or none)"),
  pub("APPLE_SIGNIN_TEAM_ID", ["web"], "the Apple team id"),
  pub("APPLE_SIGNIN_KEY_ID", ["web"], "the Sign in with Apple key's id (Apple Developer, Keys)"),
  sec("APPLE_SIGNIN_PRIVATE_KEY", ["web"], "that key's .p8 file, PEM with \\n for newlines, or base64 of the file"),

  // PostHog (one project; app_env separates)
  pub("NEXT_PUBLIC_POSTHOG_KEY", ["web"], "PostHog project key", { req: ["web"] }),
  pub("POSTHOG_PROJECT_KEY", ["web", "socket", "worker", "launch"], "the same PostHog project key, server side", { req: ["web", "socket", "worker"] }),
  sec("POSTHOG_FEATURE_FLAGS_KEY", ["web"], "PostHog feature flags secure API key (local evaluation)", { req: ["web"] }),
  pub("POSTHOG_HOST", ["web", "socket", "worker", "launch"], "the PostHog ingest host (optional; default US cloud)"),
  sec("POSTHOG_PERSONAL_API_KEY", ["worker", "launch", "ci"], "person deletion (worker); release annotations (GitHub production env); the read-only persons lookup of posthog-alias.ts (launch)", { req: ["worker"] }),
  pub("POSTHOG_PROJECT_ID", ["worker", "launch", "ci"], "PostHog project id (person deletion, annotations)"),
  pub("POSTHOG_API_HOST", ["launch", "ci"], "PostHog API host: the event check script (dev), release and launch annotations (release-prod.yml, scripts/launch/open.ts); default https://us.posthog.com"),
  pub("NEXT_PUBLIC_TELEMETRY_SINK", ["web", "ci"], "e2e PostHog sink (test builds only)", { envs: DEV }),

  // Sentry (one name per service env file, R-09)
  pub("NEXT_PUBLIC_SENTRY_DSN", ["web"], "Sentry project replay-chess-web", { req: ["web"] }),
  pub("SENTRY_DSN", ["socket", "worker"], "Sentry replay-chess-websocket (socket box) / replay-chess-worker (worker VM)", { req: ["socket", "worker"] }),
  sec("SENTRY_AUTH_TOKEN", ["web", "launch", "ci"], "Sentry org token for source maps and releases (Vercel build, GitHub production env)", { req: ["web"] }),

  // Ops and system (P11)
  sec("EDGE_CONFIG", ["web"], "Edge Config production store replay-ops (connection string)", { req: ["web"] }),
  pub("EDGE_CONFIG_ID", ["launch"], "the replay-ops store id (notice script)"),
  sec("VERCEL_API_TOKEN", ["launch", "ci"], "Vercel token for Edge Config writes (notice script)"),
  pub("VERCEL_TEAM_ID", ["launch"], "the replaychess007 Vercel team id (notice script)"),
  pub("MAINTENANCE_MODE", ["web"], "off (P11 env fallback)", { req: ["web"] }),
  pub("MAINTENANCE_AFFECTS", ["web"], "P11 env fallback (optional)"),
  pub("MAINTENANCE_RETRY_AT", ["web"], "P11 env fallback (optional)"),
  pub("MAINTENANCE_STARTS_AT", ["web"], "P11 env fallback (optional)"),
  pub("MAINTENANCE_ENDS_AT", ["web"], "P11 env fallback (optional)"),
  pub("MAINTENANCE_SOURCE", ["web"], "P11 env fallback (optional)"),
  pub("OPS_OVERRIDE", ["web", "ci"], "test hook: replaces Edge Config in tests", { envs: DEV }),
  pub("NEXT_PUBLIC_CONSENT_BAR", ["web"], "on (P11 D15, deploy-scoped)", { req: ["web"] }),
  pub("NEXT_PUBLIC_PUBLIC_V3", ["web"], "on (P11 deploy switch: the v3 marketing site; plan §1)", { req: ["web"] }),
  pub("NEXT_PUBLIC_PWA_V3", ["web"], "on (P11 deploy switch: the v3 service worker, which carries the P13 legacy eviction)", { req: ["web"] }),
  pub("SW_KILL_SWITCH", ["web", "ci"], "emergency service-worker kill build only (§8.10)", { envs: DEV }),
  pub("MIDDLEWARE_MEMBER_GATE", ["web"], "off until the claims check (§6.5 step 13) passes, then on", { req: ["web"] }),
  pub("EDGE_DOC_LIMIT", ["web"], "off", { req: ["web"] }),
  pub("LEARN_PUBLIC_V3", ["web"], "on (P8 deploy switch: the public catalogue, the uuid/cuid → slug 308s and the /try redirect that the Full and Early URL parity requires; P13 verify-1 re-run N1)", { req: ["web"] }),
  pub("LEGEND_MIN_POSITIONS", ["web"], "P8 default (optional)"),
  pub("PUZZLES_ENABLED", ["web"], "P5 kill switch (optional)"),
  pub("TRAIN_PUZZLES_DAILY_LIMIT", ["web", "ci"], "P5 default (optional)"),
  pub("LEGACY_402_MIRROR", ["web"], "P1 legacy 402 mirror (optional)"),
  pub("BLOG_PREVIEW_DRAFTS", ["web"], "local next dev only (NODE_ENV=development)", { envs: DEV }),
  pub("NEXT_PUBLIC_TWITTER_SHARE_GAME_THRESHOLD", ["web"], "legacy share banner threshold (optional)"),
  pub("NEXT_PUBLIC_DEV_WIDGETS", ["web"], "dev-only widgets", { envs: DEV }),

  // Test hooks (dev only; most are also in FORBIDDEN_IN_PRODUCTION)
  pub("ALLOW_TEST_HOOKS", ["web", "ci"], "test hooks on (dev/test builds only)", { envs: DEV }),
  pub("FLAGS_OVERRIDE", ["web", "ci"], "flag override (needs test hooks)", { envs: DEV }),
  sec("E2E_TEST_TOKEN", ["web", "ci"], "dev-only routes' bearer", { envs: DEV }),
  sec("E2E_CLEANUP_SECRET", ["web", "ci"], "dev-only cleanup route", { envs: DEV }),
  pub("ROUTE_VALIDATE_RESPONSES", ["web", "ci"], "response schema validation (tests)", { envs: DEV }),
  pub("PERF_AUTH_BYPASS", ["web", "ci"], "k6 auth bypass (perf builds only)", { envs: DEV }),
  sec("PERF_TOKEN", ["web", "ci"], "k6 auth bypass token (perf builds only)", { envs: DEV }),
  pub("NEXT_PUBLIC_GA_MEASUREMENT_ID", ["web"], "legacy Google Analytics (removed by consent-gated PostHog)", { envs: DEV }),

  // Web build (Vercel build / the local verify build)
  pub("NEXT_DIST_DIR", ["web", "ci"], "local builds' separate distDir", { envs: DEV }),
  pub("NEXT_BUNDLE_SOURCEMAPS", ["web", "ci"], "bundle analysis builds", { envs: DEV }),

  // CI and the local harness
  pub("E2E_BASE_URL", ["ci"], "remote e2e base URL", { envs: DEV }),
  pub("E2E_TOURNAMENTS_V3", ["ci"], "e2e: the server under test runs tournaments-v3 (P12 specs)", { envs: DEV }),
  pub("EVAL_PG_PORT", ["ci"], "coach real-eval harness (scripts/coach/real-eval): the local eval Postgres port", { envs: DEV }),
  pub("R9_EVAL_WORLD", ["ci"], "coach real-eval harness (scripts/coach/real-eval): the eval world's name", { envs: DEV }),
  pub("AUTHZ_BASE_URL", ["ci"], "authz walker base URL (CI integration job)", { envs: DEV }),
  pub("ECO_REVALIDATE_BASE", ["ci"], "loopback production build for eco-revalidate.int.test.ts (P13-K D-K4)", { envs: DEV }),
  pub("AUTHZ_LAUNCH_EDGE", ["ci"], "1 = AUTHZ_BASE_URL serves a NEXT_PUBLIC_LAUNCH_EDGE=on build (test/authz/launch-edge.authz.test.ts, P13 QA)", { envs: DEV }),
  pub("PROD_SMOKE_BASE_URL", ["ci", "launch"], "https://www.playchess.tech (default) or the deployment URL in launch mode"),
  sec("VERCEL_AUTOMATION_BYPASS_SECRET", ["ci"], "protection bypass for checks against a protected deployment"),
  pub("LINT_BASELINE", ["ci"], "lint-delta baseline ref", { envs: DEV }),
  pub("PR_LABELS", ["ci"], "comma list of the release PR's labels (release-prod.yml gate: enum-staged, db-contract)"),
  pub("LIVE_STOCKFISH", ["ci"], "coach live check: real engine", { envs: DEV }),
  pub("LIVE_REVIEW_PROBE", ["ci"], "coach live check: review probe", { envs: DEV }),
  pub("STOCKFISH_BIN", ["ci"], "local Stockfish binary (legend pool build)", { envs: DEV }),
  pub("WORKER_URL", ["ci"], "worker flood script target", { envs: DEV }),
  pub("E2E_CLERK_TEST_CODE", ["ci"], "Clerk development instance test OTP", { envs: DEV }),
  pub("E2E_USER_<L>_EMAIL", ["ci"], "e2e test users A–S (Clerk development instance)", { envs: DEV, pattern: /^E2E_USER_[A-Z]_EMAIL$/ }),
  sec("E2E_USER_<L>_PASSWORD", ["ci"], "e2e test users A–S (Clerk development instance)", { envs: DEV, pattern: /^E2E_USER_[A-Z]_PASSWORD$/ }),
  pub("E2E_POOL_<NN>_EMAIL", ["ci"], "e2e leased pool users (Clerk development instance)", { envs: DEV, pattern: /^E2E_POOL_\d{2}_EMAIL$/ }),
  sec("E2E_POOL_<NN>_PASSWORD", ["ci"], "e2e leased pool users (Clerk development instance)", { envs: DEV, pattern: /^E2E_POOL_\d{2}_PASSWORD$/ }),
  sec("OPENROUTER_API_KEY_CI", ["ci"], "GitHub secret: the CI OpenRouter key (nightly live smoke only, credit-limited)"),
  pub("OPS_APPLY", ["launch"], "1 = scripts/ops may write to a live API (with its token and allow-listed host); dry run otherwise"),
  // Launch and ops scripts at the repository root (scripts/ops, scripts/db; `check-env --scan scripts/ops --scan scripts/db`)
  pub("LAUNCH_PSQL", ["launch", "ci"], "the psql command the role/grant scripts run (default psql; locally a docker exec wrapper)"),
  pub("LAUNCH_PG_DUMP", ["launch"], "the pg_dump 17 command of the launch data path (default pg_dump; derived from LAUNCH_PSQL's prefix when unset)"),
  pub("LAUNCH_PG_RESTORE", ["launch"], "the pg_restore 17 command of the launch data path (default pg_restore; derived from LAUNCH_PSQL's prefix when unset)"),
  sec("TRANSIT_DIRECT_URL", ["launch"], "the LOCAL transit Postgres 17 of plan 8.4 (loopback only; the launch tools refuse any other host)"),
  sec("DRILL_DIRECT_URL", ["launch"], "the restore-drill database verify-counts --mode drill compares with its source"),
  sec("SENTRY_ALERTS_TOKEN", ["launch"], "Sentry org token with alerts read/write (scripts/ops/sentry-alerts.ts; not the build's SENTRY_AUTH_TOKEN)"),
  pub("SENTRY_ORG", ["launch"], "the Sentry organisation slug"),
  pub("SENTRY_PROJECT_WEB", ["launch"], "Sentry project slug replay-chess-web (default)"),
  pub("SENTRY_PROJECT_WS", ["launch"], "Sentry project slug replay-chess-websocket (default)"),
  pub("SENTRY_PROJECT_WORKER", ["launch"], "Sentry project slug replay-chess-worker (default)"),
  pub("SENTRY_ALERT_EMAIL", ["launch"], "the alert recipient (the owner's address; never committed)"),
  pub("SENTRY_CRON_MONITOR_LIMIT", ["launch"], "how many custom cron monitors the Sentry plan allows (optional)"),
  pub("COACH_SPEND_ALERT_USD", ["launch"], "daily OpenRouter spend that alerts (default 80 % of COACH_DAILY_BUDGET_FLOOR_USD)"),
  pub("SENTRY_API_BASE", ["launch", "ci"], "tests: the local fake API (production: the default sentry.io)", { envs: DEV }),
  sec("UPTIMEROBOT_API_KEY", ["launch"], "UptimeRobot main API key (scripts/ops/uptimerobot.ts)"),
  sec("CLOUDFLARE_DNS_TOKEN", ["launch"], "Cloudflare API token scoped to Zone.DNS:Edit on playchess.tech only (scripts/ops/dns.ts; the owner's laptop)"),
  pub("CLOUDFLARE_ZONE", ["launch"], "the zone scripts/ops/dns.ts manages (default playchess.tech; the script's allow-list decides)"),
  pub("CLOUDFLARE_API_BASE", ["launch", "ci"], "tests: the local fake API (production: the default https://api.cloudflare.com/client/v4)", { envs: DEV }),
  pub("UPTIMEROBOT_API_BASE", ["launch", "ci"], "tests: the local fake API (production: the default)", { envs: DEV }),
  pub("UPTIME_ALERT_EMAIL", ["launch"], "the uptime alert recipient (never committed)"),
  sec("BETTERSTACK_API_TOKEN", ["launch"], "Better Stack Uptime team API token (scripts/ops/betterstack.ts)"),
  pub("BETTERSTACK_API_BASE", ["launch", "ci"], "tests: the local fake API (production: the default)", { envs: DEV }),
  // P13-D3 preflight (apps/web/scripts/launch/preflight.ts), owner shell only
  pub("NEON_PROJECT_ID", ["launch"], "the new account's Neon project id (preflight P17 reads its history window and branches)"),
  sec("GITHUB_TOKEN", ["launch"], "optional read-only GitHub token (preflight P25 reads workflow runs; the public repo works without it, rate-limited)"),
  // GitHub environment `production` (plan §7.9 last paragraph) and the dev deploy secrets
  sec("NEON_API_KEY", ["ci", "launch"], "Neon API key (snapshots before migrate deploy)"),
  sec("VERCEL_TOKEN", ["ci"], "Vercel deploy token (release-prod.yml)"),
  pub("VERCEL_ORG_ID", ["ci"], "Vercel team id (release-prod.yml)"),
  pub("VERCEL_PROJECT_ID_PROD", ["ci"], "the replay-chess project id (release-prod.yml)"),
  pub("OCI_HOST", ["ci", "launch"], "the production socket box address"),
  pub("OCI_WORKER_HOST", ["ci", "launch"], "the production worker VM address"),
  pub("OCI_DEV_HOST", ["ci", "launch"], "the dev box address", { envs: DEV }),
  sec("OCI_SSH_KEY", ["ci"], "deploy SSH key (GitHub environment secret)"),
  sec("WS_ENV_FILE", ["ci"], "the rendered socket box env file (GitHub environment secret)"),
  sec("WORKER_ENV_FILE", ["ci"], "the rendered worker VM env file (GitHub environment secret)"),
  sec("WS_DEV_ENV_FILE", ["ci"], "the dev socket box env file", { envs: DEV }),
  sec("WORKER_DEV_ENV_FILE", ["ci"], "the dev worker env file", { envs: DEV }),
];

export const ENV_MANIFEST: readonly EnvEntry[] = [
  ...MAIN_ENTRIES,
  ...PAYMENTS_PROVIDER_BLOCK.entries.map((e) => ({ ...e, provider: PAYMENTS_PROVIDER_BLOCK.provider })),
];

/**
 * Retired aliases (plan §7.9; consistency R-09; owner decision OpenRouter): one name per secret, so each of these fails
 * check-env wherever it appears. The value is the name that replaced it.
 */
export const RETIRED_ALIASES: Readonly<Record<string, string>> = {
  INTERNAL_HMAC_SECRET: "INTERNAL_API_SECRET",
  RC_INTERNAL_KEYS: "INTERNAL_API_SECRET",
  INTERNAL_API_TOKEN: "INTERNAL_API_SECRET",
  TRIAL_LEDGER_PEPPER: "HASH_PEPPER",
  EMAIL_HASH_PEPPER: "HASH_PEPPER",
  LINKED_ACCOUNT_KEY: "ACCOUNT_DATA_KEYS",
  TOKEN_ENC_KEY: "ACCOUNT_DATA_KEYS",
  LINK_TOKEN_KEYS: "ACCOUNT_DATA_KEYS",
  WORKER_INTERNAL_URL: "ANALYSIS_WORKER_URL",
  WORKER_BASE_URL: "ANALYSIS_WORKER_URL",
  APP_URL: "NEXT_PUBLIC_SITE_URL (web) / WEB_APP_URL (socket, worker)",
  POSTHOG_KEY: "NEXT_PUBLIC_POSTHOG_KEY (web) / POSTHOG_PROJECT_KEY (server)",
  ANTHROPIC_API_KEY: "OPENROUTER_API_KEY (owner decision: the coach LLM is OpenRouter)",
  SOCKET_AUTH_REQUIRED: "none: identity only from the verified socket token (P2)",
  NEXT_PUBLIC_SHARE_ORIGIN: "NEXT_PUBLIC_SITE_URL (P3)",
};

/**
 * Must be absent in production (plan §7.9 "Must be absent in production", plus E2E_ALLOW_REMOTE_DB,
 * IMPORT_FAULTS_ALLOWED, NEXT_PUBLIC_TELEMETRY_SINK, OPENROUTER_BASE_URL and the socket test/transition names the
 * socket box example lists). Every retired alias is forbidden too (checked separately). Value: why.
 */
export const FORBIDDEN_IN_PRODUCTION: Readonly<Record<string, string>> = {
  PERF_AUTH_BYPASS: "k6 auth bypass",
  PERF_TOKEN: "k6 auth bypass token",
  FLAGS_OVERRIDE: "test-hook flag override",
  OPS_OVERRIDE: "test-hook Edge Config override",
  ALLOW_TEST_HOOKS: "test hooks",
  E2E_CLEANUP_SECRET: "dev-only cleanup route",
  COACH_FAKE_UPSTREAM: "coach test fake",
  COACH_FAKE_LLM: "coach test fake",
  COACH_FAULT_INJECTION: "coach test fault injection",
  CONTACT_EMAIL_DRY_RUN: "the contact form would never send",
  WORKER_FAULT: "worker test hook",
  R2_PRESIGN_MODE: "R2 presign test mode",
  ROUTE_VALIDATE_RESPONSES: "test-only response validation",
  INTERNAL_TOKEN_COMPAT: "P3 transition switch",
  SW_KILL_SWITCH: "only in an emergency kill build (§8.10)",
  NEXT_PUBLIC_GA_MEASUREMENT_ID: "legacy Google Analytics",
  E2E_ALLOW_REMOTE_DB: "e2e guard bypass",
  IMPORT_FAULTS_ALLOWED: "provider fault table test hook",
  NEXT_PUBLIC_TELEMETRY_SINK: "e2e PostHog sink",
  OPENROUTER_BASE_URL: "points the coach at a local fake instead of OpenRouter",
  LEGACY_INTERNAL_API_SECRET: "v1 transition only",
  TIMING_PROFILE: "socket test hook (fast timers)",
  ...PAYMENTS_PROVIDER_BLOCK.forbiddenInProduction,
};

/** Value rules (names only in output): values refused in the listed environments. */
export const VALUE_RULES: readonly ValueRule[] = [
  {
    name: "COACH_LLM_PROVIDER",
    environments: ["production", "preview-launch"],
    refused: ["mock"],
    reason: "the mock LLM refuses to start in production; production uses openrouter",
  },
  {
    name: "ENGINE",
    environments: ["production", "preview-launch"],
    refused: ["fake"],
    reason: "the fake engine is a test hook; production analyses with Stockfish",
  },
  ...PAYMENTS_PROVIDER_BLOCK.valueRules,
];

/**
 * Names the code may read that are deliberately NOT configuration (check-env ignores them in the code scan and in
 * turbo.json). Each with its reason.
 */
export const IGNORED: Readonly<Record<string, string>> = {
  PATH: "the OS search path (scripts spawn tools)",
  CI: "set by every CI runner; build tooling only",
  DEBUG: "debug-module logging in tooling (turbo globalEnv only)",
  GITHUB_SHA: "set by GitHub Actions",
  GITHUB_STEP_SUMMARY: "set by GitHub Actions",
  NEXT_PHASE: "set by Next.js during the build",
  NEXT_RUNTIME: "set by Next.js (nodejs | edge)",
  ANALYSIS_OUT: "output file of a hand-run fixture generator (packages/native-fixtures/scripts/analyse.ts), on a developer's machine",
  STOCKFISH_JS: "path of the engine the native-fixtures generators run (packages/native-fixtures/scripts/uci.ts), on a developer's machine",
  RC_SHOWCASE_OUT: "output folder of a hand-run picture page of the design tokens (packages/native-design/showcase/build.ts), on a developer's machine",
  P11_KNOWN_PAGES: "computed by next.config (config/build/known-pages.mjs) and inlined; never set by hand",
};

/** The manifest entry for a name (exact name first, then families), or undefined. */
export function findEnvEntry(name: string): EnvEntry | undefined {
  return ENV_MANIFEST.find((e) => !e.pattern && e.name === name) ?? ENV_MANIFEST.find((e) => e.pattern?.test(name));
}

/** Every exact (non-family) name the turbo cache key must include. */
export function turboRequiredNames(): string[] {
  return ENV_MANIFEST.filter((e) => e.turbo && !e.pattern).map((e) => e.name);
}

/** The names a service must have in production. */
export function requiredInProduction(service: EnvService): string[] {
  return ENV_MANIFEST.filter((e) => !e.pattern && e.requiredInProduction.includes(service)).map((e) => e.name);
}
