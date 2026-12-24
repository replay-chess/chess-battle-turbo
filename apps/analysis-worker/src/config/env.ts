// Analysis worker environment (phase-03 plan §7.9, §8.12 boot guards, §11.2 rule 10, TST X12). Parsed once at boot;
// a bad value stops the process with a message that names the variable and never its value. No dotenv: the worker
// reads only the environment it is given (compose `env_file` on OCI, an explicit `set -a; source .env.local-dev`
// locally), so a stray .env with production URLs can never leak into a local run.
//
// Boot guards (the worker refuses to start, exit 1):
// - APP_ENV missing or unknown;
// - WORKER_FAULT set unless APP_ENV is dev or test (so never in production);
// - ENGINE=fake unless APP_ENV=test (so never in production or on the dev box);
// - ENGINE_PROFILE / ENGINE_THREADS / ENGINE_HASH_MB that differ from the frozen `sf18-v1` profile (determinism);
// - WORKER_DATABASE_URL missing, using the Neon owner role in dev/production/local, pointing a dev or local worker
//   anywhere but a local Postgres or the dev endpoint, a production worker at the dev endpoint, or a test worker at a
//   non-local host;
// - INTERNAL_API_SECRET without `wk` as its signing kid, without a key of a caller it accepts (ws, webwk, opswk), or
//   with a `web` or `ops` key (the socket accepts those; a worker must never hold them: CT/internal/auth.ts);
// - WS_INTERNAL_URL missing in dev/production;
// - P4: IMPORT_FAULTS_ALLOWED on with APP_ENV=production (the provider fault table is a test hook, dev/faults.ts), and
//   CHESSCOM_API_BASE / LICHESS_BASE_URL other than the real providers with APP_ENV=production (import/settings.ts);
// - P6: WEAKNESS_SEED_FREEZE with APP_ENV=production, WEAKNESS_DEBOUNCE_SEC ≥ 300, a trial cap above the member cap
//   (weakness/settings.ts);
// - P7 (phase-07 plan §7.11; OpenRouter per the P7 interface check §0): with REVIEW_LLM_TEXT on, the LLM config
//   (llm/index.ts llmConfigFromEnv: COACH_LLM_PROVIDER=mock refused with APP_ENV=production, OPENROUTER_API_KEY and
//   COACH_TEXT_MODEL required for openrouter, COACH_MODEL_PRICES / COACH_OPENROUTER_PROVIDER_PREFS parsed); the
//   breaker budget (COACH_DAILY_BUDGET_FLOOR_USD, COACH_BUDGET_PER_MEMBER_USD, COACH_DAILY_BUDGET_MAX_USD) and the
//   interactive engine (ENGINE_INTERACTIVE_NODES_DEFAULT / _MAX, ENGINE_INTERACTIVE_IDLE_MS) out of range.
// - P10 (phase-10 plan §7.10; build plan WP0-SCHEMA): EMAIL_TRANSPORT=resend without RESEND_API_KEY or EMAIL_FROM, or
//   with APP_ENV=test; only some of the three VAPID_* names, of the three APNS_* or of the three FCM_* names; a short UNSUBSCRIBE_SECRET / PUSH_CLICK_SECRET /
//   HASH_PEPPER; a malformed ACCOUNT_DATA_KEYS ring; R2_ENDPOINT (the local S3 fake) with APP_ENV=production; only some
//   of the R2 credentials; WEB_APP_URL not https in production; REMINDER_MAX_RUNS_PER_DAY outside 1..1440.
// - P13 (phase-13 plan §7.6, §8.6; parseBackupSettings): BACKUP_ENABLED without the whole backup set
//   (BACKUP_DATABASE_URL, BACKUP_AGE_RECIPIENT, R2_BACKUP_BUCKET/_ACCESS_KEY_ID/_SECRET_ACCESS_KEY/_ENDPOINT); only some
//   of the R2_BACKUP_* names; BACKUP_DATABASE_URL as the owner role, on a Neon pooler host, or against the environment's
//   database rules (as WORKER_DATABASE_URL); an age recipient that is not age1…; BACKUP_PREFIX neon/production outside
//   production or anything else in production; R2_BACKUP_ENDPOINT that is not https://<account>.r2.cloudflarestorage.com
//   in production.
import {
  parseKeyRing,
  restrictKeyRing,
  WORKER_ACCEPTED_KIDS,
  WORKER_FORBIDDEN_KIDS,
  type KeyRing,
} from "@repo/contracts/internal/auth";
import { aiPermissionForEveryone } from "@repo/contracts/http/preferences.plain";
import { AppEnv } from "@repo/contracts/http/system";
import { WORKER_PORT } from "@repo/contracts/internal/kick";
import { ENGINE_PROFILE } from "@repo/chess-analysis/version";
import { BANK_LINE_NODES } from "@repo/chess-analysis/puzzle/line";
import { isDevHost } from "@repo/db/seed-guards";
import { createPrivateKey } from "node:crypto";
import { hostname } from "node:os";
import { parseImportSettings, type ImportSettings } from "../import/settings";
import { parseWeaknessSettings, type WeaknessSettings } from "../weakness/settings";
import { FaultsAllowedError, parseFaultsAllowed } from "../dev/faults";
import { parseFault, type Fault } from "./faults";
import {
  ENGINE_INTERACTIVE_IDLE_MS_DEFAULT,
  ENGINE_NODES_DEFAULT,
  ENGINE_NODES_MAX,
  ENGINE_NODES_MIN,
} from "@repo/contracts/internal/engine";
import { MICRO_USD_PER_USD, reviewTextLimitsFromEnv, type ReviewTextLimits } from "@repo/contracts/limits";
import { llmConfigFromEnv, OpenRouterConfigError, type WorkerLlmConfig } from "../llm";

export type AppEnvName = "dev" | "production" | "test" | "local";
export type LogLevel = "debug" | "info" | "warn" | "error";

export interface WorkerEnv {
  appEnv: AppEnvName;
  port: number;
  /** 0.0.0.0 inside the container (dev/production: the docker network), 127.0.0.1 for test and local runs. */
  host: string;
  databaseUrl: string;
  /** `neon` = @neondatabase/serverless over HTTP (P3-D11); `pg` = a plain Postgres (CI, local Docker). */
  dbDriver: "neon" | "pg";
  /** The full INTERNAL_API_SECRET ring; its signing kid is `wk` (the worker's emits and load probes). */
  internalKeys: KeyRing;
  /** The same ring restricted to the kids the worker accepts (WORKER_ACCEPTED_KIDS). */
  acceptKeys: KeyRing;
  /** The socket server's base URL for `/internal/emit` and `/internal/load`; null = no emits, no lag pause. */
  wsInternalUrl: string | null;
  /** `lockedBy` prefix; the boot id is appended at runtime. Unique per concurrently running worker. */
  workerId: string;
  engine: {
    kind: "stockfish" | "fake";
    path: string;
    threads: number;
    hashMb: number;
    profile: string;
    /** Lower the engine process priority (nice 19). A harmless extra next to the cgroup slice (P3-D8). */
    nice: boolean;
  };
  evalCache: { enabled: boolean; path: string; seedUrl: string | null; maxGb: number };
  lagPauseMs: number;
  /** The env fault hook (dev/test only). */
  fault: Fault | null;
  sentryDsn: string | null;
  posthog: { key: string; host: string } | null;
  logLevel: LogLevel;
  /** P4 imports (phase-04 §7.9): window, analysis budget, provider base URLs (production: the real ones only). */
  imports: ImportSettings;
  /** P4 (§7.7.4): IMPORT_FAULTS_ALLOWED, the provider fault table and `/internal/dev/fault` (never in production). */
  faultsAllowed: boolean;
  /**
   * P5 (phase-05 plan §7.6, §7.8): BANK_EXTRACT_ENABLED (default on; off = the kill switch: J1 is skipped, the
   * analysis still completes, EXTRACT_MISTAKES rows wait) and BANK_LINE_NODES (the node budget of one line search,
   * default 500000).
   */
  bank: { enabled: boolean; lineNodes: number };
  /**
   * P6 (phase-06 plan §7.7): WEAKNESS_JOBS_ENABLED (the kill switch; default off in production until P13),
   * WEAKNESS_ANALYSE_CAP(_TRIAL) (J4's targets), WEAKNESS_DEBOUNCE_SEC (< 300) and the WEAKNESS_SEED_FREEZE test hook.
   */
  weakness: WeaknessSettings;
  /** P7 (phase-07 plan §7.8, §7.11, §8.9): the coach's worker side. */
  coach: CoachSettings;
  /** P10 (phase-10 plan §7.8-7.10): the account and notification jobs' settings (deps.account). */
  account: AccountSettings;
  /** P13 (phase-13 plan §7.6): the nightly BACKUP job (deps.backup). */
  backup: BackupSettings;
}

/**
 * P13 BACKUP settings (phase-13 plan §7.6, §8.6, D9; interface check N30, §7). Values are never logged;
 * `describeBackup` prints names and states only.
 */
export interface BackupSettings {
  /** BACKUP_ENABLED (default off): the `backup` slice plans the daily 21:00 UTC row only when on (prod worker only). */
  enabled: boolean;
  /** BACKUP_PREFIX: `neon/production` in production (the only value allowed there), `neon/dev` elsewhere by default. */
  prefix: string;
  /** BACKUP_DATABASE_URL: the direct (non-pooler) endpoint, role replay_backup; null = the job is not configured. */
  databaseUrl: string | null;
  /** BACKUP_AGE_RECIPIENT: the age public key (age1…); the private key stays offline with the owner. */
  ageRecipient: string | null;
  /** BACKUP_PG_DUMP_CMD (default `pg_dump`) as argv; locally a `docker exec … rc-p13-dev-pg pg_dump` wrapper. */
  pgDumpCmd: string[];
  /** BACKUP_PG_RESTORE_CMD (default `pg_restore`): used only for `--list` (the TOC check). */
  pgRestoreCmd: string[];
  /**
   * R2_BACKUP_* (an Object R/W token scoped to the backup bucket); the shape of the worker's R2 client settings
   * (r2/client.ts), so `r2Client()` caches one client for it. null = not configured.
   */
  r2: {
    accountId: string;
    accessKeyId: string;
    secretAccessKey: string;
    bucket: string;
    privateBucket: null;
    endpoint: string;
  } | null;
}

/** The prefix production backups live under (D9: `replay-backups/neon/production/…`). */
export const BACKUP_PREFIX_PRODUCTION = "neon/production";
/** The default prefix outside production (a manual run on dev writes here, D9). */
export const BACKUP_PREFIX_DEV = "neon/dev";

/** Splits a command setting into argv (whitespace-separated; no shell, so no quoting or expansion). */
export function commandArgv(raw: string | null, fallback: string, name: string): string[] {
  const argv = (raw ?? fallback).split(/\s+/).filter(Boolean);
  if (argv.length === 0) throw new EnvError(`${name} is empty`);
  if (argv.some((a) => /[;&|`$<>\\]/.test(a))) throw new EnvError(`${name} must be a plain command and arguments (no shell syntax)`);
  return argv;
}

/** Whether every value the BACKUP job needs is set (the handler is registered only then). */
export function backupConfigured(b: BackupSettings): b is BackupSettings & {
  databaseUrl: string;
  ageRecipient: string;
  r2: NonNullable<BackupSettings["r2"]>;
} {
  return b.databaseUrl !== null && b.ageRecipient !== null && b.r2 !== null;
}

/** BACKUP_ENABLED alone (the recurring slice reads only this; boot already parsed the whole set). */
export function backupEnabled(raw: RawEnv): boolean {
  return flag(raw, "BACKUP_ENABLED", false);
}

/** P13's backup settings (phase-13 plan §7.6). Exported for the tests and the recurring slice; loadEnv calls it. */
export function parseBackupSettings(raw: RawEnv, appEnv: AppEnvName): BackupSettings {
  const enabled = backupEnabled(raw);
  const prefix = (str(raw, "BACKUP_PREFIX") ?? (appEnv === "production" ? BACKUP_PREFIX_PRODUCTION : BACKUP_PREFIX_DEV)).replace(/\/+$/, "");
  if (!/^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*$/.test(prefix)) throw new EnvError("BACKUP_PREFIX must be lower-case path segments like neon/dev");
  if (appEnv === "production" && prefix !== BACKUP_PREFIX_PRODUCTION) {
    throw new EnvError(`BACKUP_PREFIX must be ${BACKUP_PREFIX_PRODUCTION} with APP_ENV=production`);
  }
  if (appEnv !== "production" && prefix === BACKUP_PREFIX_PRODUCTION) {
    throw new EnvError(`BACKUP_PREFIX ${BACKUP_PREFIX_PRODUCTION} is refused with APP_ENV=${appEnv} (its retention would delete production copies)`);
  }

  const databaseUrl = str(raw, "BACKUP_DATABASE_URL");
  if (databaseUrl !== null) {
    let parsed: URL;
    try {
      parsed = new URL(databaseUrl);
    } catch {
      throw new EnvError("BACKUP_DATABASE_URL does not parse");
    }
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") throw new EnvError("BACKUP_DATABASE_URL must be a postgres:// URL");
    if (parsed.searchParams.has("host") || parsed.searchParams.has("hostaddr")) throw new EnvError("BACKUP_DATABASE_URL must not override the host in its parameters");
    const host = parsed.hostname.toLowerCase();
    const role = decodeURIComponent(parsed.username);
    const local = LOCAL_HOSTS.has(host);
    if (appEnv !== "test" && OWNER_ROLES.has(role)) {
      throw new EnvError(`BACKUP_DATABASE_URL uses the owner role ${role}: the dump runs as replay_backup`);
    }
    // pg_dump needs a session (SET, snapshot): a transaction-pooling endpoint breaks it.
    if (host.includes("-pooler.")) throw new EnvError("BACKUP_DATABASE_URL must be the direct endpoint, not the pooler");
    if ((appEnv === "dev" || appEnv === "local") && !local && !isDevHost(host)) {
      throw new EnvError(`BACKUP_DATABASE_URL host ${host} is not a local Postgres or the dev endpoint (APP_ENV=${appEnv})`);
    }
    if (appEnv === "production" && isDevHost(host)) throw new EnvError("BACKUP_DATABASE_URL points a production backup at the dev endpoint");
    if (appEnv === "test" && !local) throw new EnvError(`BACKUP_DATABASE_URL host ${host} is not local (APP_ENV=test)`);
  }

  const ageRecipient = str(raw, "BACKUP_AGE_RECIPIENT");
  if (ageRecipient !== null && !/^age1(pq1)?[02-9ac-hj-np-z]{50,4000}$/.test(ageRecipient)) {
    throw new EnvError("BACKUP_AGE_RECIPIENT must be an age public key (age1…)");
  }

  const r2Names = ["R2_BACKUP_BUCKET", "R2_BACKUP_ACCESS_KEY_ID", "R2_BACKUP_SECRET_ACCESS_KEY", "R2_BACKUP_ENDPOINT"] as const;
  const r2Values = r2Names.map((n) => str(raw, n));
  const r2Set = r2Values.filter((v) => v !== null).length;
  if (r2Set !== 0 && r2Set !== r2Names.length) throw new EnvError(`${r2Names.join(", ")} go together`);
  const [bucket, accessKeyId, secretAccessKey] = r2Values;
  const endpoint = httpUrl(raw, "R2_BACKUP_ENDPOINT");
  if (endpoint !== null) {
    const url = new URL(endpoint);
    const r2Host = url.protocol === "https:" && url.hostname.toLowerCase().endsWith(".r2.cloudflarestorage.com");
    if (appEnv === "production" && !r2Host) throw new EnvError("R2_BACKUP_ENDPOINT must be https://<account>.r2.cloudflarestorage.com with APP_ENV=production");
    if (!r2Host && !LOCAL_HOSTS.has(url.hostname.toLowerCase())) throw new EnvError("R2_BACKUP_ENDPOINT must be R2 or a local S3 fake");
  }
  if (bucket && !/^[a-z0-9][a-z0-9-]{2,62}$/.test(bucket)) throw new EnvError("R2_BACKUP_BUCKET is not a bucket name");

  const settings: BackupSettings = {
    enabled,
    prefix,
    databaseUrl,
    ageRecipient,
    pgDumpCmd: commandArgv(str(raw, "BACKUP_PG_DUMP_CMD"), "pg_dump", "BACKUP_PG_DUMP_CMD"),
    pgRestoreCmd: commandArgv(str(raw, "BACKUP_PG_RESTORE_CMD"), "pg_restore", "BACKUP_PG_RESTORE_CMD"),
    r2:
      bucket && accessKeyId && secretAccessKey && endpoint
        ? { accountId: "backup", accessKeyId, secretAccessKey, bucket, privateBucket: null, endpoint }
        : null,
  };
  if (enabled && !backupConfigured(settings)) {
    throw new EnvError("BACKUP_ENABLED needs BACKUP_DATABASE_URL, BACKUP_AGE_RECIPIENT and the R2_BACKUP_* names");
  }
  return settings;
}

/** What boot logs about the backup settings: names and states only, never a value. */
export function describeBackup(b: BackupSettings): Record<string, string | boolean> {
  return {
    enabled: b.enabled,
    configured: backupConfigured(b),
    prefix: b.prefix,
    r2: b.r2 === null ? "off" : b.r2.endpoint.includes(".r2.cloudflarestorage.com") ? "r2" : "override",
    pgDump: b.pgDumpCmd[0] ?? "",
  };
}

/**
 * P10 worker settings (phase-10 plan §7.10). Every secret is optional at boot: the stubs and the jobs that need one
 * end their row `skipped: "not_configured"` instead of failing the whole worker, so a worker image can ship before the
 * owner has set the keys (stage B owner actions). Values are never logged; `describeAccount` prints names and states.
 */
export interface AccountSettings {
  /** NOTIFY_SENDING (default on, off with APP_ENV=test): off = notification rows are kept and marked SKIPPED "sending_off". */
  sending: boolean;
  /**
   * EMAIL_TRANSPORT: `resend` (the production default once RESEND_API_KEY is set) or `dry-run` (the default elsewhere:
   * records the message, never calls Resend).
   */
  email: { transport: "resend" | "dry-run"; resendApiKey: string | null; from: string | null };
  /** VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT: all three or none (none = push is not configured). */
  vapid: { publicKey: string; privateKey: string; subject: string } | null;
  /** APNS_KEY_ID / APNS_TEAM_ID / APNS_PRIVATE_KEY (docs/native R9): all three or none (none = no push to the iOS app). */
  apns: { keyId: string; teamId: string; privateKey: string } | null;
  /** FCM_PROJECT_ID / FCM_CLIENT_EMAIL / FCM_PRIVATE_KEY: all three or none (none = no push to the Android app). */
  fcm: { projectId: string; clientEmail: string; privateKey: string } | null;
  /** REMINDER_MAX_RUNS_PER_DAY (default 24): the Neon wake cap for reminder minutes (§8.11 merge rule). */
  reminderMaxRunsPerDay: number;
  /** UNSUBSCRIBE_SECRET / PUSH_CLICK_SECRET: HMAC keys of the signed links (≥ 32 characters each). */
  unsubscribeSecret: string | null;
  pushClickSecret: string | null;
  /** R2 (export ZIPs to the private bucket, avatar/export sweeps); null = no credentials. */
  r2: {
    accountId: string;
    accessKeyId: string;
    secretAccessKey: string;
    bucket: string | null;
    privateBucket: string | null;
    /** R2_ENDPOINT: a local S3-compatible fake (never in production); default https://<account>.r2.cloudflarestorage.com */
    endpoint: string;
  } | null;
  /** POSTHOG_PERSONAL_API_KEY + POSTHOG_PROJECT_ID: the person-delete step of ACCOUNT_PURGE; null = step skipped. */
  posthogAdmin: { personalApiKey: string; projectId: string } | null;
  /** ACCOUNT_DATA_KEYS `kid:base64key,…` (32-byte keys, the first one seals): AccountDeletion.emailEnc. */
  accountDataKeys: { kid: string; key: Buffer }[];
  /** WEB_APP_URL: absolute links in emails and export downloads (no trailing slash). */
  webAppUrl: string | null;
  /** HASH_PEPPER (= P4's trial-ledger pepper): AccountDeletion hashes. */
  hashPepper: string | null;
}

/** The shortest accepted HMAC secret / pepper (32 random bytes as hex or base64 are longer). */
export const ACCOUNT_SECRET_MIN_LENGTH = 32;
/** REMINDER_MAX_RUNS_PER_DAY default (plan §8.11). */
export const REMINDER_MAX_RUNS_PER_DAY_DEFAULT = 24;

/** Parses ACCOUNT_DATA_KEYS (`kid:base64key,…`). Messages name the variable and the position, never key material. */
export function parseAccountDataKeys(value: string | null): { kid: string; key: Buffer }[] {
  if (value === null) return [];
  const out: { kid: string; key: Buffer }[] = [];
  const parts = value.split(",").map((p) => p.trim()).filter(Boolean);
  parts.forEach((part, i) => {
    const colon = part.indexOf(":");
    const kid = colon > 0 ? part.slice(0, colon) : "";
    const raw = colon > 0 ? part.slice(colon + 1) : "";
    if (!/^[a-z0-9]{1,16}$/.test(kid)) throw new EnvError(`ACCOUNT_DATA_KEYS entry ${i + 1}: the kid must be 1-16 chars of a-z, 0-9`);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw new EnvError(`ACCOUNT_DATA_KEYS entry ${i + 1}: the key is not base64`);
    const key = Buffer.from(raw, "base64");
    if (key.length !== 32) throw new EnvError(`ACCOUNT_DATA_KEYS entry ${i + 1}: the key must be 32 bytes`);
    if (out.some((k) => k.kid === kid)) throw new EnvError(`ACCOUNT_DATA_KEYS entry ${i + 1}: duplicate kid`);
    out.push({ kid, key });
  });
  return out;
}

function secret(raw: RawEnv, name: string): string | null {
  const v = str(raw, name);
  if (v !== null && v.length < ACCOUNT_SECRET_MIN_LENGTH) {
    throw new EnvError(`${name} must be at least ${ACCOUNT_SECRET_MIN_LENGTH} characters`);
  }
  return v;
}

/**
 * A PEM private key from one environment line: as it is, with `\\n` for its line breaks (an env file, a Google service
 * account's JSON), or base64 of the whole file. The type is checked, so a wrong key fails the boot, not the first push.
 */
function privateKeyPem(raw: RawEnv, name: string, type: "ec" | "rsa"): string | null {
  const v = str(raw, name);
  if (v === null) return null;
  const pem = (v.includes("-----BEGIN") ? v : Buffer.from(v, "base64").toString("utf8")).replace(/\\n/g, "\n");
  try {
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType === type && (type === "rsa" || key.asymmetricKeyDetails?.namedCurve === "prime256v1")) return pem;
  } catch {
    // The message below; never the parser's, which can quote the input.
  }
  throw new EnvError(`${name} must be a PEM private key (${type === "ec" ? "P-256" : "RSA"})`);
}

/** All of the names or none; the values in order, or null. */
function together(raw: RawEnv, names: readonly [string, string, string]): boolean {
  const set = names.filter((n) => str(raw, n) !== null).length;
  if (set !== 0 && set !== 3) throw new EnvError(`${names[0]}, ${names[1]} and ${names[2]} go together`);
  return set === 3;
}

/** The iOS app's push credentials (docs/native R9). */
function parseApns(raw: RawEnv): AccountSettings["apns"] {
  if (!together(raw, ["APNS_KEY_ID", "APNS_TEAM_ID", "APNS_PRIVATE_KEY"])) return null;
  const keyId = str(raw, "APNS_KEY_ID")!;
  const teamId = str(raw, "APNS_TEAM_ID")!;
  if (!/^[A-Z0-9]{10}$/.test(keyId)) throw new EnvError("APNS_KEY_ID must be the 10-character key id");
  if (!/^[A-Z0-9]{10}$/.test(teamId)) throw new EnvError("APNS_TEAM_ID must be the 10-character team id");
  return { keyId, teamId, privateKey: privateKeyPem(raw, "APNS_PRIVATE_KEY", "ec")! };
}

/** The Android app's push credentials: a Firebase service account (docs/native R9). */
function parseFcm(raw: RawEnv): AccountSettings["fcm"] {
  if (!together(raw, ["FCM_PROJECT_ID", "FCM_CLIENT_EMAIL", "FCM_PRIVATE_KEY"])) return null;
  const projectId = str(raw, "FCM_PROJECT_ID")!;
  const clientEmail = str(raw, "FCM_CLIENT_EMAIL")!;
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) throw new EnvError("FCM_PROJECT_ID must be a Firebase project id");
  if (!/^[^\s@]+@[^\s@]+\.gserviceaccount\.com$/.test(clientEmail)) throw new EnvError("FCM_CLIENT_EMAIL must be a service account address");
  return { projectId, clientEmail, privateKey: privateKeyPem(raw, "FCM_PRIVATE_KEY", "rsa")! };
}

/** P10's worker settings (phase-10 plan §7.10). Exported for the tests; loadEnv calls it. */
export function parseAccountSettings(raw: RawEnv, appEnv: AppEnvName): AccountSettings {
  const resendApiKey = str(raw, "RESEND_API_KEY");
  const from = str(raw, "EMAIL_FROM");
  // Default: Resend in production once its key is set (a worker image may ship before the owner sets it: dry-run until
  // then, logged as a warning at boot), dry-run everywhere else.
  const transportRaw = (str(raw, "EMAIL_TRANSPORT") ?? (appEnv === "production" && resendApiKey !== null ? "resend" : "dry-run")).toLowerCase();
  if (transportRaw !== "resend" && transportRaw !== "dry-run") throw new EnvError("EMAIL_TRANSPORT must be resend or dry-run");
  const transport = transportRaw;
  if (transport === "resend") {
    if (appEnv === "test") throw new EnvError("EMAIL_TRANSPORT=resend is refused with APP_ENV=test (use dry-run)");
    if (resendApiKey === null) throw new EnvError("EMAIL_TRANSPORT=resend needs RESEND_API_KEY");
    if (from === null) throw new EnvError("EMAIL_TRANSPORT=resend needs EMAIL_FROM");
  }
  if (from !== null && !/<[^<>@\s]+@[^<>@\s]+>$|^[^<>@\s]+@[^<>@\s]+$/.test(from)) {
    throw new EnvError("EMAIL_FROM must be an address or `Name <address>`");
  }

  const vapidNames = ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"] as const;
  const vapidValues = vapidNames.map((n) => str(raw, n));
  const vapidSet = vapidValues.filter((v) => v !== null).length;
  if (vapidSet !== 0 && vapidSet !== 3) throw new EnvError("VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT go together");
  const [publicKey, privateKey, subject] = vapidValues;
  if (subject && !/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject)) {
    throw new EnvError("VAPID_SUBJECT must be a mailto: or https: URL");
  }
  for (const [name, v] of [["VAPID_PUBLIC_KEY", publicKey], ["VAPID_PRIVATE_KEY", privateKey]] as const) {
    if (v && !/^[A-Za-z0-9_-]+=*$/.test(v)) throw new EnvError(`${name} must be base64url`);
  }

  const r2Names = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"] as const;
  const r2Values = r2Names.map((n) => str(raw, n));
  const r2Set = r2Values.filter((v) => v !== null).length;
  if (r2Set !== 0 && r2Set !== 3) throw new EnvError("R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY go together");
  const endpointOverride = httpUrl(raw, "R2_ENDPOINT");
  if (endpointOverride !== null && appEnv === "production") {
    throw new EnvError("R2_ENDPOINT is a local S3 fake override: it is refused with APP_ENV=production");
  }
  const [accountId, accessKeyId, secretAccessKey] = r2Values;
  const r2 =
    accountId && accessKeyId && secretAccessKey
      ? {
          accountId,
          accessKeyId,
          secretAccessKey,
          bucket: str(raw, "R2_BUCKET"),
          privateBucket: str(raw, "R2_PRIVATE_BUCKET"),
          endpoint: endpointOverride ?? `https://${accountId}.r2.cloudflarestorage.com`,
        }
      : null;

  const personalApiKey = str(raw, "POSTHOG_PERSONAL_API_KEY");
  const projectId = str(raw, "POSTHOG_PROJECT_ID");
  if ((personalApiKey === null) !== (projectId === null)) {
    throw new EnvError("POSTHOG_PERSONAL_API_KEY and POSTHOG_PROJECT_ID go together");
  }
  if (projectId !== null && !/^\d{1,12}$/.test(projectId)) throw new EnvError("POSTHOG_PROJECT_ID must be a number");

  const webAppUrl = httpUrl(raw, "WEB_APP_URL");
  if (webAppUrl !== null && appEnv === "production" && !webAppUrl.startsWith("https://")) {
    throw new EnvError("WEB_APP_URL must be https with APP_ENV=production");
  }

  return {
    sending: flag(raw, "NOTIFY_SENDING", appEnv !== "test"),
    email: { transport, resendApiKey, from },
    vapid: publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null,
    apns: parseApns(raw),
    fcm: parseFcm(raw),
    reminderMaxRunsPerDay: int(raw, "REMINDER_MAX_RUNS_PER_DAY", 1, 1440) ?? REMINDER_MAX_RUNS_PER_DAY_DEFAULT,
    unsubscribeSecret: secret(raw, "UNSUBSCRIBE_SECRET"),
    pushClickSecret: secret(raw, "PUSH_CLICK_SECRET"),
    r2,
    posthogAdmin: personalApiKey && projectId ? { personalApiKey, projectId } : null,
    accountDataKeys: parseAccountDataKeys(str(raw, "ACCOUNT_DATA_KEYS")),
    webAppUrl,
    hashPepper: secret(raw, "HASH_PEPPER"),
  };
}

/** What boot logs about the account settings: names and states only, never a value. */
export function describeAccount(a: AccountSettings): Record<string, string | number | boolean> {
  return {
    sending: a.sending,
    emailTransport: a.email.transport,
    push: a.vapid !== null,
    pushIos: a.apns !== null,
    pushAndroid: a.fcm !== null,
    r2: a.r2 === null ? "off" : a.r2.endpoint.endsWith(".r2.cloudflarestorage.com") ? "r2" : "override",
    posthogDelete: a.posthogAdmin !== null,
    accountDataKids: a.accountDataKeys.map((k) => k.kid).join(",") || "none",
    reminderMaxRunsPerDay: a.reminderMaxRunsPerDay,
    linksSigned: a.unsubscribeSecret !== null && a.pushClickSecret !== null,
  };
}

/** P7 worker settings (phase-07 plan §7.11). */
export interface CoachSettings {
  /**
   * REVIEW_LLM_TEXT (default off: a build with P7 behaves as before until the owner turns it on): the kill switch of the
   * LLM review text. Off → every REVIEW_TEXT job writes P3's templates without a model call, and a finished live game
   * queues no REVIEW_TEXT job.
   */
  reviewLlmText: boolean;
  /** The LLM transport (llm/index.ts); null while REVIEW_LLM_TEXT is off (no key or model needed then). */
  llm: WorkerLlmConfig | null;
  /** COACH_AI_PERMISSION=everyone (docs/native R16; the web reads the same name). Default: app accounts only. */
  aiPermissionForEveryone: boolean;
  /** The breaker budget of tomorrow's `coach_spend_days` row (D6), in µUSD. `maxMicroUsd` null = no ceiling. */
  budget: { floorMicroUsd: number; perMemberMicroUsd: number; maxMicroUsd: number | null };
  /**
   * FIX-3 (verify-3 B1/S3): the per-member background review-text budget (@repo/contracts/limits REVIEW_TEXT_LIMITS,
   * COACH_LIMIT_REVIEW_TEXT_DAY / _MONTH / _COST_MICRO_USD), enforced at enqueue and at run; never the chat cost cap.
   */
  reviewTextLimits: ReviewTextLimits;
  /** The interactive engine lane (`/engine/analyse`, §7.7). */
  interactive: { nodesDefault: number; nodesMax: number; idleMs: number };
}

/** D6 defaults: floor $5 a day, $0.08 per entitled member. */
export const COACH_DAILY_BUDGET_FLOOR_USD_DEFAULT = 5;
export const COACH_BUDGET_PER_MEMBER_USD_DEFAULT = 0.08;

/** A USD amount (≥ 0, ≤ $100,000, up to 6 decimals) → µUSD; undefined when unset. */
function usd(raw: RawEnv, name: string): number | undefined {
  const v = str(raw, name);
  if (v === null) return undefined;
  if (!/^\d+(\.\d{1,6})?$/.test(v)) throw new EnvError(`${name} must be a USD amount like 5 or 0.08`);
  const n = Number(v);
  if (n > 100_000) throw new EnvError(`${name} must be at most 100000`);
  return Math.round(n * MICRO_USD_PER_USD);
}

/** The P7 settings (also read lazily by the coach housekeeping slice, so both see the same values). */
export function parseCoachSettings(raw: RawEnv, appEnv: AppEnvName): CoachSettings {
  const reviewLlmText = flag(raw, "REVIEW_LLM_TEXT", false);
  let llm: WorkerLlmConfig | null = null;
  if (reviewLlmText) {
    try {
      llm = llmConfigFromEnv(raw, appEnv);
    } catch (error) {
      if (error instanceof OpenRouterConfigError) throw new EnvError(error.message);
      throw error;
    }
  }
  const floorMicroUsd = usd(raw, "COACH_DAILY_BUDGET_FLOOR_USD") ?? COACH_DAILY_BUDGET_FLOOR_USD_DEFAULT * MICRO_USD_PER_USD;
  const perMemberMicroUsd = usd(raw, "COACH_BUDGET_PER_MEMBER_USD") ?? Math.round(COACH_BUDGET_PER_MEMBER_USD_DEFAULT * MICRO_USD_PER_USD);
  const maxMicroUsd = usd(raw, "COACH_DAILY_BUDGET_MAX_USD") ?? null;
  if (maxMicroUsd !== null && maxMicroUsd < floorMicroUsd) {
    throw new EnvError("COACH_DAILY_BUDGET_MAX_USD must be at least COACH_DAILY_BUDGET_FLOOR_USD");
  }
  const reviewText = reviewTextLimitsFromEnv(raw);
  if (reviewText.invalid.length > 0) throw new EnvError(`${reviewText.invalid.join(", ")} must be a positive integer`);
  const nodesMax = int(raw, "ENGINE_INTERACTIVE_NODES_MAX", ENGINE_NODES_MIN, ENGINE_NODES_MAX) ?? ENGINE_NODES_MAX;
  const nodesDefault = int(raw, "ENGINE_INTERACTIVE_NODES_DEFAULT", ENGINE_NODES_MIN, ENGINE_NODES_MAX) ?? Math.min(ENGINE_NODES_DEFAULT, nodesMax);
  if (nodesDefault > nodesMax) throw new EnvError("ENGINE_INTERACTIVE_NODES_DEFAULT must not exceed ENGINE_INTERACTIVE_NODES_MAX");
  return {
    reviewLlmText,
    llm,
    aiPermissionForEveryone: aiPermissionForEveryone(raw),
    budget: { floorMicroUsd, perMemberMicroUsd, maxMicroUsd },
    reviewTextLimits: reviewText.limits,
    interactive: {
      nodesDefault,
      nodesMax,
      idleMs: int(raw, "ENGINE_INTERACTIVE_IDLE_MS", 1_000, 86_400_000) ?? ENGINE_INTERACTIVE_IDLE_MS_DEFAULT,
    },
  };
}

export class EnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvError";
  }
}

type RawEnv = Readonly<Record<string, string | undefined>>;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "postgres"]);
const OWNER_ROLES = new Set(["neondb_owner"]);
const DEFAULT_ENGINE_PATH = "/usr/local/bin/stockfish";
const DEFAULT_CACHE_PATH = "/data/evalcache/evals.sqlite";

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

function httpUrl(raw: RawEnv, name: string): string | null {
  const v = str(raw, name);
  if (v === null) return null;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    throw new EnvError(`${name} is not a URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new EnvError(`${name} must be http(s)`);
  return v.replace(/\/+$/, "");
}

/** Checks the database URL against the environment. Never echoes the URL (it holds a password). */
function databaseTarget(appEnv: AppEnvName, url: string): { driver: "neon" | "pg" } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new EnvError("WORKER_DATABASE_URL does not parse");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new EnvError("WORKER_DATABASE_URL must be a postgres:// URL");
  }
  const host = parsed.hostname.toLowerCase();
  const role = decodeURIComponent(parsed.username);
  const local = LOCAL_HOSTS.has(host);
  // `local` (a developer's machine, the .env.example default) is held to the dev rules: a local run must never reach
  // the production branch, the old project or any other Neon host, and never as the owner role (FIX-1).
  if (appEnv !== "test" && OWNER_ROLES.has(role)) {
    throw new EnvError(`WORKER_DATABASE_URL uses the owner role ${role}: the worker runs as replay_worker`);
  }
  if ((appEnv === "dev" || appEnv === "local") && !local && !isDevHost(host)) {
    throw new EnvError(`WORKER_DATABASE_URL host ${host} is not a local Postgres or the dev endpoint (APP_ENV=${appEnv})`);
  }
  if (appEnv === "production" && isDevHost(host)) {
    throw new EnvError("WORKER_DATABASE_URL points a production worker at the dev endpoint");
  }
  if (appEnv === "test" && !local) {
    throw new EnvError(`WORKER_DATABASE_URL host ${host} is not local (APP_ENV=test)`);
  }
  return { driver: host.endsWith(".neon.tech") ? "neon" : "pg" };
}

function keyRing(raw: RawEnv): KeyRing {
  try {
    return parseKeyRing(raw.INTERNAL_API_SECRET, { bareKid: "wk" });
  } catch (error) {
    // parseKeyRing never echoes key material; keep only its message.
    throw new EnvError(`INTERNAL_API_SECRET: ${error instanceof Error ? error.message : "invalid key ring"}`);
  }
}

/** Parses and checks the environment. Throws EnvError on anything the worker must not start with. */
/**
 * WORKER_ID when none is set: `<APP_ENV>-<host>`, so two machines that both leave it unset never share an id (the
 * reaper treats rows of another boot of the same id as orphans). It was `<APP_ENV>-worker`, which a laptop worker
 * and the dev VM (WORKER_ID=dev-worker) would have shared on the same database (FIX-2). At most 30 characters.
 */
export function defaultWorkerId(appEnv: string, host: string = hostname()): string {
  const slug = host
    .toLowerCase()
    .replace(/\.local$/, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${appEnv}-${slug || "host"}`.slice(0, 30).replace(/-+$/, "");
}

export function loadEnv(raw: RawEnv = process.env): WorkerEnv {
  const appEnvParsed = AppEnv.safeParse(str(raw, "APP_ENV"));
  if (!appEnvParsed.success) throw new EnvError("APP_ENV must be one of dev, production, test, local");
  const appEnv = appEnvParsed.data;

  // ── Test hooks (TST X12) ──────────────────────────────────────────────────────────────────────────────────────
  const faultRaw = str(raw, "WORKER_FAULT");
  let fault: Fault | null = null;
  if (faultRaw !== null) {
    if (appEnv !== "dev" && appEnv !== "test") {
      throw new EnvError(`WORKER_FAULT is a test hook: it is refused with APP_ENV=${appEnv}`);
    }
    try {
      fault = parseFault(faultRaw);
    } catch (error) {
      throw new EnvError(`WORKER_FAULT: ${error instanceof Error ? error.message : "invalid"}`);
    }
  }
  let faultsAllowed: boolean;
  try {
    faultsAllowed = parseFaultsAllowed(raw, appEnv);
  } catch (error) {
    if (error instanceof FaultsAllowedError) throw new EnvError(error.message);
    throw error;
  }
  const engineKind = (str(raw, "ENGINE") ?? "stockfish").toLowerCase();
  if (engineKind !== "stockfish" && engineKind !== "fake") throw new EnvError("ENGINE must be stockfish or fake");
  if (engineKind === "fake" && appEnv !== "test") {
    throw new EnvError(`ENGINE=fake is a test hook: it is refused with APP_ENV=${appEnv}`);
  }

  // ── The engine profile is code, not configuration (determinism, §8.13) ────────────────────────────────────────
  const profile = str(raw, "ENGINE_PROFILE") ?? ENGINE_PROFILE.id;
  if (profile !== ENGINE_PROFILE.id) {
    throw new EnvError(`ENGINE_PROFILE must be ${ENGINE_PROFILE.id} (the profile this build grades with)`);
  }
  const threads = int(raw, "ENGINE_THREADS", 1, 64) ?? ENGINE_PROFILE.threads;
  if (threads !== ENGINE_PROFILE.threads) throw new EnvError(`ENGINE_THREADS must be ${ENGINE_PROFILE.threads} (profile ${profile})`);
  const hashMb = int(raw, "ENGINE_HASH_MB", 1, 65_536) ?? ENGINE_PROFILE.hashMb;
  if (hashMb !== ENGINE_PROFILE.hashMb) throw new EnvError(`ENGINE_HASH_MB must be ${ENGINE_PROFILE.hashMb} (profile ${profile})`);

  // ── Database (P3-D11; role replay_worker) ───────────────────────────────────────────────────────────────────
  const databaseUrl = str(raw, "WORKER_DATABASE_URL");
  if (databaseUrl === null) throw new EnvError("WORKER_DATABASE_URL is required");
  const { driver } = databaseTarget(appEnv, databaseUrl);

  // ── Internal auth (P3-D21) ──────────────────────────────────────────────────────────────────────────────────
  const internalKeys = keyRing(raw);
  if (appEnv !== "local" && internalKeys.signingKid !== "wk") {
    throw new EnvError("INTERNAL_API_SECRET must list the worker's own kid `wk` first");
  }
  const forbidden = WORKER_FORBIDDEN_KIDS.filter((kid) => internalKeys.keys.has(kid));
  if (forbidden.length > 0) {
    throw new EnvError(
      `INTERNAL_API_SECRET holds the ${forbidden.join(", ")} key: the worker must hold only wk and its callers' keys (${WORKER_ACCEPTED_KIDS.join(", ")})`,
    );
  }
  const acceptKeys = restrictKeyRing(internalKeys, WORKER_ACCEPTED_KIDS);
  if (appEnv !== "local" && acceptKeys.keys.size === 0) {
    throw new EnvError(`INTERNAL_API_SECRET holds no key the worker accepts (${WORKER_ACCEPTED_KIDS.join(", ")})`);
  }

  const wsInternalUrl = httpUrl(raw, "WS_INTERNAL_URL");
  if (wsInternalUrl === null && (appEnv === "dev" || appEnv === "production")) {
    throw new EnvError(`WS_INTERNAL_URL is required with APP_ENV=${appEnv}`);
  }

  const workerId = str(raw, "WORKER_ID") ?? defaultWorkerId(appEnv);
  // lockedBy is varchar(40): "<workerId>-<8-char boot id>".
  if (!/^[a-z0-9][a-z0-9-]{0,29}$/.test(workerId)) throw new EnvError("WORKER_ID must be 1-30 chars of a-z, 0-9 and -");

  const cacheEnabled = flag(raw, "EVAL_CACHE", true);
  const cachePath = str(raw, "EVAL_CACHE_PATH") ?? DEFAULT_CACHE_PATH;
  const seedUrl = httpUrl(raw, "EVAL_CACHE_SEED_URL");
  const maxGb = int(raw, "EVAL_CACHE_MAX_GB", 1, 64) ?? 4;

  const posthogKey = str(raw, "POSTHOG_PROJECT_KEY");
  const logLevel = (str(raw, "LOG_LEVEL") ?? (appEnv === "test" ? "warn" : "info")) as LogLevel;
  if (!["debug", "info", "warn", "error"].includes(logLevel)) throw new EnvError("LOG_LEVEL must be debug, info, warn or error");

  return {
    appEnv,
    port: int(raw, "PORT", 0, 65_535) ?? WORKER_PORT,
    host: appEnv === "dev" || appEnv === "production" ? "0.0.0.0" : "127.0.0.1",
    databaseUrl,
    dbDriver: driver,
    internalKeys,
    acceptKeys,
    wsInternalUrl,
    workerId,
    engine: {
      kind: engineKind,
      path: str(raw, "ENGINE_PATH") ?? DEFAULT_ENGINE_PATH,
      threads,
      hashMb,
      profile,
      nice: true,
    },
    evalCache: { enabled: cacheEnabled, path: cachePath, seedUrl, maxGb },
    lagPauseMs: int(raw, "LAG_PAUSE_MS", 1, 10_000) ?? 40,
    fault,
    sentryDsn: str(raw, "SENTRY_DSN"),
    posthog: posthogKey ? { key: posthogKey, host: str(raw, "POSTHOG_HOST") ?? "https://us.i.posthog.com" } : null,
    logLevel,
    imports: parseImportSettings(raw, appEnv),
    faultsAllowed,
    bank: {
      enabled: flag(raw, "BANK_EXTRACT_ENABLED", true),
      lineNodes: int(raw, "BANK_LINE_NODES", BANK_LINE_NODES_MIN, BANK_LINE_NODES_MAX) ?? BANK_LINE_NODES,
    },
    weakness: parseWeaknessSettings(raw, appEnv),
    coach: parseCoachSettings(raw, appEnv),
    account: parseAccountSettings(raw, appEnv),
    backup: parseBackupSettings(raw, appEnv),
  };
}

/** The accepted range of BANK_LINE_NODES (a line search under 10k nodes is noise; over 5M blows the §7.6 budget). */
export const BANK_LINE_NODES_MIN = 10_000;
export const BANK_LINE_NODES_MAX = 5_000_000;

/** A kick body's `fault` is honoured only in APP_ENV=test (§7.5); elsewhere it is ignored, never an error. */
export function kickFaultsHonoured(appEnv: AppEnvName): boolean {
  return appEnv === "test";
}
