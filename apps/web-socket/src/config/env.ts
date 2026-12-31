// Socket server environment (phase-02 plan 7.9). Parsed once at boot; a bad value stops the process with a message
// that names the variable and never its value. No dotenv: the server reads only the environment it is given
// (compose `env_file` on OCI, an explicit `set -a; source …` locally), so apps/web-socket/.env (production URLs) can
// never leak into a local run.
import { parseKeyRing, type KeyRing } from "@repo/contracts/internal/auth";
import { parseSocketKeyRing, SOCKET_TOKEN_BARE_KID } from "@repo/contracts/socket/token";
import { AppEnv } from "@repo/contracts/http/system";

export type AppEnvName = "dev" | "production" | "test" | "local";

export interface ServerEnv {
  appEnv: AppEnvName;
  port: number;
  /** Exact origins allowed to open a socket (plan 7.4.1 `allowRequest`); empty = any (only in test/local). */
  allowedOrigins: string[];
  /** v1 handlers for clients without `proto: 2` (until the parity gate). */
  protocolV1: boolean;
  /** SOCKET_TOKEN_SECRET (user tokens). */
  socketKeys: KeyRing;
  /** INTERNAL_API_SECRET (service HMAC keys, plan 7.5.1). */
  internalKeys: KeyRing;
  webAppUrl: string | null;
  /**
   * ANALYSIS_WORKER_URL (P3 §7.4): where the socket kicks the analysis worker after a finish commits
   * (`http://analysis-worker:3003` on the dev box; `http://localhost:3003` locally). Required with APP_ENV=dev; optional
   * elsewhere (production has no worker until P13, test/local run without one). Null = no kicks (the worker's own
   * drain-end sweep and the web's lost-kick heal still pick the jobs up).
   */
  analysisWorkerUrl: string | null;
  databaseUrl: string | null;
  journalDir: string | null;
  /** `TIMING_PROFILE=fast` (APP_ENV=test only). */
  timingProfile: "real" | "fast";
  /** Tuning overrides (plan 7.9: "env only for tests and tuning"). Undefined = the plan default. */
  overrides: {
    checkpointPlies?: number;
    checkpointMaxAgeMs?: number;
    graceMs?: number;
    firstMoveMs?: number;
    rematchMs?: number;
    resumeMaxWaitMs?: number;
  };
  posthog: { key: string; host: string } | null;
  sentryDsn: string | null;
  logLevel: "debug" | "info" | "warn" | "error";
  /** `x-forwarded-for` is trusted for the per-IP guard (Caddy in front on OCI). */
  trustProxy: boolean;
  /**
   * RATINGS_APPLY (phase-09 plan 7.9, 14.3): the kill switch of the rating fragment. `off` finishes rated games without
   * touching player_ratings and sends `game:result.ratings: null`; the recompute tool catches up later. Default on.
   */
  ratingsApply: boolean;
  /**
   * P12 (phase-12 plan §7.10; interface check D-E): the arena tournament engine. `engine` false (TOURNAMENT_ENGINE
   * unset or off, the default) = the runtime, scheduler and pairer do not boot, WS-7 answers 202 `{ armed: 0 }` and the
   * four `tournament:*` commands ack `not_found`. The tuning values are the plan's defaults unless set.
   */
  tournaments: TournamentEnv;
}

export interface TournamentEnv {
  engine: boolean;
  /** TOURNAMENT_PAIR_TICK_MS: the pairing tick of an arena with ≥ 2 searchers. */
  pairTickMs: number;
  /** TOURNAMENT_PAIR_BATCH: pairs per INT-10 call (1–8). */
  pairBatch: number;
  /** TOURNAMENT_RESYNC_MS: the schedule re-sync from INT-9 (the web's Data Cache). */
  resyncMs: number;
  /** TOURNAMENT_POOL_GRACE_MS: a search survives this long after the searcher's last socket left. */
  poolGraceMs: number;
}

export const TOURNAMENT_ENV_DEFAULTS: Readonly<Omit<TournamentEnv, "engine">> = Object.freeze({
  pairTickMs: 1_000,
  pairBatch: 8,
  resyncMs: 3_600_000,
  poolGraceMs: 10_000,
});

export class EnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvError";
  }
}

type RawEnv = Readonly<Record<string, string | undefined>>;

function str(raw: RawEnv, name: string): string | null {
  const v = raw[name]?.trim();
  return v ? v : null;
}

function int(raw: RawEnv, name: string, min: number, max: number): number | undefined {
  const v = str(raw, name);
  if (v === null) return undefined;
  if (!/^\d+$/.test(v)) throw new EnvError(`${name} must be an integer`);
  const n = Number(v);
  if (n < min || n > max) throw new EnvError(`${name} must be within ${min}..${max}`);
  return n;
}

function flag(raw: RawEnv, name: string, fallback: boolean): boolean {
  const v = str(raw, name)?.toLowerCase();
  if (v === undefined || v === null) return fallback;
  if (["on", "1", "true", "yes"].includes(v)) return true;
  if (["off", "0", "false", "no"].includes(v)) return false;
  throw new EnvError(`${name} must be on or off`);
}

function keyRing(name: string, parse: () => KeyRing): KeyRing {
  try {
    return parse();
  } catch (error) {
    // parseKeyRing never echoes key material; keep only its message.
    throw new EnvError(`${name}: ${error instanceof Error ? error.message : "invalid key ring"}`);
  }
}

/**
 * Parses the environment. Throws EnvError on anything the server must not start with:
 * - APP_ENV missing or unknown (the token `env` check depends on it);
 * - TIMING_PROFILE set with any APP_ENV other than `test` (plan 7.9: the process exits at boot);
 * - ALLOWED_ORIGINS unset in dev/production (the origin check fails closed);
 * - SOCKET_TOKEN_SECRET without a key outside test/local.
 */
export function loadEnv(raw: RawEnv = process.env): ServerEnv {
  const appEnvRaw = str(raw, "APP_ENV");
  const appEnvParsed = AppEnv.safeParse(appEnvRaw);
  if (!appEnvParsed.success) throw new EnvError("APP_ENV must be one of dev, production, test, local");
  const appEnv = appEnvParsed.data;

  const profileRaw = str(raw, "TIMING_PROFILE");
  if (profileRaw !== null && appEnv !== "test") {
    throw new EnvError("TIMING_PROFILE is a test hook: it is refused unless APP_ENV=test");
  }
  if (profileRaw !== null && profileRaw !== "real" && profileRaw !== "fast") {
    throw new EnvError("TIMING_PROFILE must be real or fast");
  }

  const allowedOrigins = (str(raw, "ALLOWED_ORIGINS") ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  if (allowedOrigins.length === 0 && (appEnv === "dev" || appEnv === "production")) {
    throw new EnvError("ALLOWED_ORIGINS is required when APP_ENV is dev or production");
  }
  for (const origin of allowedOrigins) {
    if (!/^https?:\/\/[^/\s]+$/.test(origin)) throw new EnvError("ALLOWED_ORIGINS must list origins like https://host");
  }

  const internalKeys = keyRing("INTERNAL_API_SECRET", () => parseKeyRing(raw.INTERNAL_API_SECRET));
  let socketKeys = keyRing("SOCKET_TOKEN_SECRET", () => parseSocketKeyRing(raw.SOCKET_TOKEN_SECRET));
  // Plan 7.1.7: during the WP-D rollout the web app may still sign v2 tokens with the old bare shared secret
  // (read under kid `s0`). Accepted outside production only, and only when the ring has no `s0` of its own.
  const legacy = str(raw, "LEGACY_INTERNAL_API_SECRET");
  if (legacy && appEnv !== "production" && !socketKeys.keys.has(SOCKET_TOKEN_BARE_KID)) {
    const keys = new Map(socketKeys.keys);
    keys.set(SOCKET_TOKEN_BARE_KID, Buffer.from(legacy, "utf8"));
    socketKeys = { signingKid: socketKeys.signingKid ?? SOCKET_TOKEN_BARE_KID, keys };
  }
  if (socketKeys.keys.size === 0 && (appEnv === "dev" || appEnv === "production")) {
    throw new EnvError("SOCKET_TOKEN_SECRET is required when APP_ENV is dev or production");
  }

  const analysisWorkerUrl = str(raw, "ANALYSIS_WORKER_URL")?.replace(/\/+$/, "") ?? null;
  if (analysisWorkerUrl === null && appEnv === "dev") {
    throw new EnvError("ANALYSIS_WORKER_URL is required when APP_ENV is dev (the socket kicks the analysis worker)");
  }
  if (analysisWorkerUrl !== null && !/^https?:\/\/[^/\s?#]+$/.test(analysisWorkerUrl)) {
    throw new EnvError("ANALYSIS_WORKER_URL must be an origin like http://analysis-worker:3003");
  }

  const tournamentEngine = flag(raw, "TOURNAMENT_ENGINE", false);
  const webAppUrl = str(raw, "WEB_APP_URL");
  if (tournamentEngine && webAppUrl === null && (appEnv === "dev" || appEnv === "production")) {
    throw new EnvError("WEB_APP_URL is required when TOURNAMENT_ENGINE is on (the scheduler and the pairer call the web)");
  }

  const posthogKey = str(raw, "POSTHOG_PROJECT_KEY");
  const logLevelRaw = str(raw, "LOG_LEVEL") ?? (appEnv === "test" ? "warn" : "info");
  if (!["debug", "info", "warn", "error"].includes(logLevelRaw)) throw new EnvError("LOG_LEVEL must be debug, info, warn or error");

  return {
    appEnv,
    port: int(raw, "PORT", 0, 65_535) ?? 3002,
    allowedOrigins,
    protocolV1: flag(raw, "PROTOCOL_V1", false),
    socketKeys,
    internalKeys,
    webAppUrl,
    analysisWorkerUrl,
    databaseUrl: str(raw, "DATABASE_URL"),
    journalDir: str(raw, "JOURNAL_DIR"),
    timingProfile: profileRaw === "fast" ? "fast" : "real",
    overrides: {
      checkpointPlies: int(raw, "CHECKPOINT_PLIES", 1, 200),
      checkpointMaxAgeMs: int(raw, "CHECKPOINT_MAX_AGE_MS", 100, 600_000),
      graceMs: int(raw, "GRACE_MS", 100, 600_000),
      firstMoveMs: int(raw, "FIRST_MOVE_MS", 100, 600_000),
      rematchMs: int(raw, "REMATCH_MS", 100, 600_000),
      resumeMaxWaitMs: int(raw, "RESUME_MAX_WAIT_MS", 100, 600_000),
    },
    posthog: posthogKey ? { key: posthogKey, host: str(raw, "POSTHOG_HOST") ?? "https://us.i.posthog.com" } : null,
    sentryDsn: str(raw, "SENTRY_DSN"),
    logLevel: logLevelRaw as ServerEnv["logLevel"],
    trustProxy: flag(raw, "TRUST_PROXY", appEnv === "dev" || appEnv === "production"),
    ratingsApply: flag(raw, "RATINGS_APPLY", true),
    tournaments: {
      engine: tournamentEngine,
      pairTickMs: int(raw, "TOURNAMENT_PAIR_TICK_MS", 100, 60_000) ?? TOURNAMENT_ENV_DEFAULTS.pairTickMs,
      pairBatch: int(raw, "TOURNAMENT_PAIR_BATCH", 1, 8) ?? TOURNAMENT_ENV_DEFAULTS.pairBatch,
      resyncMs: int(raw, "TOURNAMENT_RESYNC_MS", 1_000, 86_400_000) ?? TOURNAMENT_ENV_DEFAULTS.resyncMs,
      poolGraceMs: int(raw, "TOURNAMENT_POOL_GRACE_MS", 0, 600_000) ?? TOURNAMENT_ENV_DEFAULTS.poolGraceMs,
    },
  };
}

/** True when an Origin header may open a socket. A request without Origin (non-browser client) is allowed. */
export function originAllowed(env: Pick<ServerEnv, "allowedOrigins" | "appEnv">, origin: string | undefined): boolean {
  if (!origin) return true;
  if (env.allowedOrigins.length === 0) return env.appEnv === "test" || env.appEnv === "local";
  return env.allowedOrigins.includes(origin.replace(/\/+$/, ""));
}
