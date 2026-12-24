/**
 * B-L3 · tie returning users' old PostHog history to their new identity (phase-13 plan §6.5 step 19, §10.1; P13-D2).
 *
 * For every non-system user WHOSE OLD DISTINCT ID IS ALREADY A POSTHOG PERSON (verify-1 security F4: plan §11.5 rests
 * on "the alias script's $set affects only person profiles that already exist", and a capture-API `$set` would create a
 * person for anyone else): `$create_alias` with `distinct_id = users.referenceId` (the new app's distinct id) and
 * `alias = users.googleId` (the old site's distinct id, launch/ASSUMPTIONS.md A-9), then a `$set` of the person
 * properties `legacy_user: true`, `legacy_joined_at` (the account's creation date) and, for admins, `is_internal: true`
 * (excluded by the project's internal-users filter). Sent with the capture API (`POST <host>/batch/`, 100 events a
 * request, at most 5 requests a second), project key POSTHOG_PROJECT_KEY, host POSTHOG_HOST. Who exists is read first,
 * read-only, from the private API: `POST <POSTHOG_API_HOST>/api/projects/<POSTHOG_PROJECT_ID>/query/` (HogQL over
 * `person_distinct_ids`, 100 ids a call, Bearer POSTHOG_PERSONAL_API_KEY). Without that read nothing is sent.
 *
 * Only for people whose stored choice allows analytics (`user_settings.consent`; docs/native/BACKEND-COMPLIANCE.md C1):
 * the alias and the `$set` name the account, so they follow the rule of every other server event. Right before opening
 * nobody has chosen yet, so that run finds nobody; it can be repeated once people have.
 *
 *   pnpm --filter web exec tsx scripts/launch/posthog-alias.ts            # dry run: who would be aliased (counts)
 *   pnpm --filter web exec tsx scripts/launch/posthog-alias.ts --apply    # sends, then one audit_logs row
 *   options: --target-env NAME (default PROD_DIRECT_URL), --i-am-in-the-window
 *
 * Hosts (both the capture and the API host): a loopback host (the PostHog sink of the local stack) always; any other
 * host only with `--apply`, `--i-am-in-the-window` AND the host listed in LAUNCH_ALLOWED_HOSTS (stage B, the owner's
 * launch shell). A dry run against a live host counts the eligible users without the lookup. Nothing is
 * printed but counts and hosts (no id, e-mail or key). Aliasing is idempotent at PostHog, so a re-run is harmless.
 * Exit 0 ok, 1 a batch failed, 2 usage/guard.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeAudit } from "@repo/db/audit";
import { allowedHosts, isLoopbackHost, LaunchGuardError, WINDOW_CONSENT_FLAG } from "./lib/guard";
import { openDb, redactUrls, resolveTarget, rows } from "./lib/db-target";

export const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";
export const DEFAULT_POSTHOG_API_HOST = "https://us.posthog.com";
export const LOOKUP_IDS_PER_CALL = 100;
export const BATCH_EVENTS = 100;
export const MIN_SPACING_MS = 200;
export const LIB = "replay-launch-alias";

type Db = ReturnType<typeof openDb>;
type Env = Record<string, string | undefined>;

export interface AliasUser {
  referenceId: string;
  googleId: string;
  createdAt: Date;
  admin: boolean;
}

/** Non-system users with an old distinct id who allow analytics (system users carry `system:` after B-L1, and their codes). */
export const ALIAS_USERS_SQL = `SELECT "referenceId", "googleId", ("createdAt" AT TIME ZONE 'UTC') AS "createdAt", (role = 'ADMIN') AS admin
  FROM users
 WHERE "googleId" NOT LIKE 'system:%' AND code NOT IN ('CHESS_BOT_001', 'DEMO_PLAYER_001') AND "googleId" <> ''
   AND EXISTS (SELECT 1 FROM user_settings s WHERE s."userId" = users.id AND s.consent @> '{"v":1,"analytics":true}'::jsonb)
 ORDER BY id`;

/** Pure: the two capture events of one user. */
export function eventsFor(u: AliasUser, at: Date): Record<string, unknown>[] {
  const timestamp = at.toISOString();
  return [
    { event: "$create_alias", distinct_id: u.referenceId, properties: { distinct_id: u.referenceId, alias: u.googleId, $lib: LIB }, timestamp },
    {
      event: "$set",
      distinct_id: u.referenceId,
      properties: { $lib: LIB, $set: { legacy_user: true, legacy_joined_at: u.createdAt.toISOString().slice(0, 10), ...(u.admin ? { is_internal: true } : {}) } },
      timestamp,
    },
  ];
}

/** Pure: events in capture batches. */
export function batches<T>(xs: readonly T[], size: number = BATCH_EVENTS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

/** The capture host, after the host rules in the header. Returns its origin. */
export function captureHost(env: Env, argv: readonly string[], apply: boolean): { origin: string; host: string; loopback: boolean } {
  return guardedHost(env.POSTHOG_HOST?.trim() || DEFAULT_POSTHOG_HOST, "POSTHOG_HOST", env, argv, apply);
}

/** The private API host (the persons lookup), after the same rules. */
export function apiHost(env: Env, argv: readonly string[], apply: boolean): { origin: string; host: string; loopback: boolean } {
  return guardedHost(env.POSTHOG_API_HOST?.trim() || DEFAULT_POSTHOG_API_HOST, "POSTHOG_API_HOST", env, argv, apply);
}

function guardedHost(raw: string, name: string, env: Env, argv: readonly string[], apply: boolean): { origin: string; host: string; loopback: boolean } {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new LaunchGuardError(`refusing: ${name} is not a URL`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new LaunchGuardError(`refusing: ${name} is not http(s)`);
  const host = u.hostname.toLowerCase();
  if (isLoopbackHost(host)) return { origin: u.origin, host, loopback: true };
  if (!apply) return { origin: u.origin, host, loopback: false }; // a dry run sends nothing
  if (!argv.includes(WINDOW_CONSENT_FLAG)) throw new LaunchGuardError(`refusing: sending to ${host} needs ${WINDOW_CONSENT_FLAG} (stage B only)`);
  if (!allowedHosts(env.LAUNCH_ALLOWED_HOSTS).includes(host)) throw new LaunchGuardError(`refusing: ${host} is not listed in LAUNCH_ALLOWED_HOSTS`);
  return { origin: u.origin, host, loopback: false };
}

/** Pure: the HogQL statement that returns which of `ids` are distinct ids of existing persons. */
export function lookupQuery(ids: readonly string[]): string {
  const list = ids.map((id) => `'${id.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`).join(", ");
  return `SELECT distinct_id FROM person_distinct_ids WHERE distinct_id IN (${list})`;
}

/** Which of `ids` already are PostHog persons (read-only HogQL, LOOKUP_IDS_PER_CALL ids a call). Throws on any failure. */
export async function existingPersons(
  ids: readonly string[],
  opts: { origin: string; projectId: string; personalKey: string; fetchImpl?: typeof fetch },
): Promise<Set<string>> {
  const doFetch = opts.fetchImpl ?? fetch;
  const found = new Set<string>();
  for (const chunk of batches(ids, LOOKUP_IDS_PER_CALL)) {
    const res = await doFetch(`${opts.origin}/api/projects/${encodeURIComponent(opts.projectId)}/query/`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${opts.personalKey}` },
      body: JSON.stringify({ query: { kind: "HogQLQuery", query: lookupQuery(chunk) } }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`the persons lookup answered ${res.status}`);
    const body = (await res.json()) as { results?: unknown[][] };
    for (const row of body.results ?? []) if (typeof row[0] === "string") found.add(row[0]);
  }
  return found;
}

export interface AliasResult {
  users: number;
  /** Users whose old distinct id is an existing person (null: not looked up, a dry run against a live host). */
  persons: number | null;
  events: number;
  sent: number;
  failedBatches: number;
}

export async function runAlias(
  db: Db,
  opts: {
    apply: boolean;
    origin: string;
    apiKey: string | undefined;
    /** Which old distinct ids are persons; null = not looked up (only a dry run may skip it). */
    lookup: ((ids: readonly string[]) => Promise<Set<string>>) | null;
    fetchImpl?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    now?: () => Date;
  },
): Promise<AliasResult> {
  const all = await rows<AliasUser>(db, ALIAS_USERS_SQL);
  if (opts.apply && !opts.lookup) throw new LaunchGuardError("refusing: --apply needs the persons lookup (POSTHOG_PERSONAL_API_KEY, POSTHOG_PROJECT_ID)");
  const known = opts.lookup ? await opts.lookup(all.map((u) => u.googleId)) : null;
  const users = known ? all.filter((u) => known.has(u.googleId)) : all;
  const now = opts.now ?? (() => new Date());
  const events = users.flatMap((u) => eventsFor(u, now()));
  const out: AliasResult = { users: all.length, persons: known ? users.length : null, events: events.length, sent: 0, failedBatches: 0 };
  if (!opts.apply) return out;
  if (!opts.apiKey) throw new LaunchGuardError("refusing: POSTHOG_PROJECT_KEY is not set (never printed)");
  const doFetch = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (const b of batches(events)) {
    const t0 = Date.now();
    const res = await doFetch(`${opts.origin}/batch/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: opts.apiKey, batch: b }),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (res && res.ok) out.sent += b.length;
    else out.failedBatches++;
    const wait = MIN_SPACING_MS - (Date.now() - t0);
    if (wait > 0) await sleep(wait);
  }
  // One row per complete run, also when no user was a person: `users` = everyone looked up (backfill-all's verify).
  if (out.failedBatches === 0) {
    await writeAudit(db, { category: "SYSTEM", action: "backfill.posthog_alias", actorKind: "SYSTEM", targetType: "backfill", targetId: "posthog_alias", meta: { users: out.users, persons: out.persons ?? 0, events: out.sent } }, { strict: true });
  }
  return out;
}

export async function main(argv: readonly string[], env: Env = process.env, log: (s: string) => void = (s) => console.log(s)): Promise<number> {
  let apply = false;
  let envName: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--apply") apply = true;
    else if (a === "--dry-run" || a === WINDOW_CONSENT_FLAG) continue;
    else if (a === "--target-env") envName = argv[++i];
    else {
      log(`posthog-alias: unknown argument ${a}`);
      return 2;
    }
  }
  const target = resolveTarget("new", { env, argv, envName });
  const ph = captureHost(env, argv, apply);
  const api = apiHost(env, argv, apply);
  log(`target   ${target.label} (${target.guard.kind})`);
  log(`posthog  ${ph.host}${ph.loopback ? " (loopback sink)" : ""}; persons lookup ${api.host}`);
  log(`mode     ${apply ? "APPLY" : "dry run (pass --apply to send)"}`);
  const projectId = env.POSTHOG_PROJECT_ID?.trim();
  const personalKey = env.POSTHOG_PERSONAL_API_KEY?.trim();
  // A dry run reads a live API only in the window (the same rule as sending); a loopback sink always answers.
  const mayLookup = api.loopback || apply;
  const lookup = mayLookup && projectId && personalKey ? (ids: readonly string[]) => existingPersons(ids, { origin: api.origin, projectId, personalKey }) : null;
  const db = openDb(target);
  try {
    const r = await runAlias(db, { apply, origin: ph.origin, apiKey: env.POSTHOG_PROJECT_KEY?.trim(), lookup });
    log(`users    ${r.users} non-system user(s) who allow analytics; ${r.persons === null ? "persons not looked up" : `${r.persons} already PostHog persons`}; ${r.events} event(s)${apply ? `; sent ${r.sent}, failed batches ${r.failedBatches}` : ""}`);
    return apply && r.failedBatches > 0 ? 1 : 0;
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`posthog-alias failed: ${redactUrls(err instanceof Error ? `${err.name}: ${err.message}` : String(err))}`);
      process.exit(err instanceof LaunchGuardError ? 2 : 1);
    },
  );
}
