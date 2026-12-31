// Server-side environment fences for test hooks (plan §11.2 H9, §11.6, P1-13).
//
// Self-contained on purpose: it reads process.env directly and imports nothing,
// so the `main` cherry-pick of the hotfix lane does not depend on `lib/env.ts`.
//
// VERCEL_ENV is never consulted: the dev project `replay-chess-dev` deploys with
// VERCEL_ENV=production, so a VERCEL_ENV fence would lock hooks out of dev.

type Env = Readonly<Record<string, string | undefined>>;

/** App environments in which test hooks may run. */
const HOOK_APP_ENVS: ReadonlySet<string> = new Set(["dev", "test"]);

/**
 * True only when `NEXT_PUBLIC_APP_ENV` is `dev` or `test` AND `ALLOW_TEST_HOOKS=1`.
 * With neither variable set (the live project today) every hook is off.
 */
export function testHooksEnabled(env: Env = process.env): boolean {
  const appEnv = env.NEXT_PUBLIC_APP_ENV;
  return appEnv !== undefined && HOOK_APP_ENVS.has(appEnv) && env.ALLOW_TEST_HOOKS === "1";
}

// The one `isNonProdApp()` guard lives in lib/billing/products.ts (registry GUARD_SOURCES); don't add another here.

// ── Phase 12 (phase-12 plan §7.10, D12-18; build plan P12-B) ────────────────────────────────────────────────────────
// Server-only settings of the tournaments and the admin console, read here so every reader shares one parse. Never
// printed; the secret is only length-checked.

/** TOURNAMENT_INVITE_SECRET: at least this many characters (32 random bytes, base64 or hex, per environment). */
export const TOURNAMENT_INVITE_SECRET_MIN_LENGTH = 32;
/** The arena cap until the 256-player k6 run passes on the dev socket box (D12-18). */
export const TOURNAMENT_MAX_PLAYERS_DEFAULT = 64;
/** The most TOURNAMENT_MAX_PLAYERS may be raised to (the schema bound of `maxParticipants`). */
export const TOURNAMENT_MAX_PLAYERS_CEILING = 256;
/** ADM-11's per-call timeout for the socket's and the worker's `/internal/metrics`. */
export const ADMIN_HEALTH_TIMEOUT_MS_DEFAULT = 2_000;
const ADMIN_HEALTH_TIMEOUT_MS_MAX = 8_000;

/** Thrown when TOURNAMENT_INVITE_SECRET is missing or too short; the message never contains the value. */
export class TournamentInviteSecretError extends Error {
  constructor(reason: "missing" | "too_short") {
    super(
      reason === "missing"
        ? "TOURNAMENT_INVITE_SECRET is not set"
        : `TOURNAMENT_INVITE_SECRET must be at least ${TOURNAMENT_INVITE_SECRET_MIN_LENGTH} characters`,
    );
    this.name = "TournamentInviteSecretError";
  }
}

/**
 * The HMAC key of the inviter tag (plan §8.8). Throws when unset or shorter than the minimum, so a misconfigured
 * deployment fails at the first invite instead of signing with a weak key. Rotating it only drops the "invited by"
 * line on old links.
 */
export function tournamentInviteSecret(env: Env = process.env): string {
  const value = env.TOURNAMENT_INVITE_SECRET?.trim();
  if (!value) throw new TournamentInviteSecretError("missing");
  if (value.length < TOURNAMENT_INVITE_SECRET_MIN_LENGTH) throw new TournamentInviteSecretError("too_short");
  return value;
}

/** Whether invites can be signed in this environment (the inviter line is simply absent otherwise). */
export function tournamentInviteSecretConfigured(env: Env = process.env): boolean {
  const value = env.TOURNAMENT_INVITE_SECRET?.trim();
  return !!value && value.length >= TOURNAMENT_INVITE_SECRET_MIN_LENGTH;
}

function intIn(raw: string | undefined, min: number, max: number): number | null {
  if (raw === undefined || raw.trim() === "" || !/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

/**
 * TOURNAMENT_MAX_PLAYERS (D12-18): the cap ADM-8 enforces, 64 by default, never above 256 and never below 2. An
 * invalid value falls back to the default rather than to the ceiling (the box has not been load-tested above it).
 */
export function tournamentMaxPlayers(env: Env = process.env): number {
  return intIn(env.TOURNAMENT_MAX_PLAYERS, 2, TOURNAMENT_MAX_PLAYERS_CEILING) ?? TOURNAMENT_MAX_PLAYERS_DEFAULT;
}

/** ADMIN_HEALTH_TIMEOUT_MS: 2,000 by default, 100…8,000 (an admin page never waits on a dead box for long). */
export function adminHealthTimeoutMs(env: Env = process.env): number {
  return intIn(env.ADMIN_HEALTH_TIMEOUT_MS, 100, ADMIN_HEALTH_TIMEOUT_MS_MAX) ?? ADMIN_HEALTH_TIMEOUT_MS_DEFAULT;
}
