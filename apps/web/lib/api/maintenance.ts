// The maintenance gate of route() (api-design §2 step 3 "Maintenance gate", phase-04 plan §5.8, §7.10; FIX-1; phase-11
// plan §7.3 "Maintenance gate in the route wrapper", D10; owner P11 WP-F): the operational switch that takes one area of
// the API down with `503 maintenance` while the rest of the app keeps working. Two inputs, checked in this order:
//
// 1. P4's env switch (FX-8), answered before auth, and only while MAINTENANCE_MODE is unset (with MAINTENANCE_MODE
//    `active`/`scheduled` the same MAINTENANCE_AFFECTS names the env notice's areas and only the notice gate reads it):
//      MAINTENANCE_AFFECTS   comma list of areas that are down, e.g. `import` (unset/empty = nothing is down)
//      MAINTENANCE_RETRY_AT  optional ISO time the area is expected back (`details.retryAt`, `Retry-After`)
//    → `503 maintenance {details: {affects: [area], retryAt?}}`.
// 2. P11's maintenance notice (getOps(): Edge Config `replay-ops.notice`, env fallback `MAINTENANCE_MODE`): while a
//    notice is `active`, every route of an affected area answers `503 maintenance {details: {retryAt, notice}}` with
//    `Retry-After: max(60, seconds to endsAt)`. `affects: ["all"]` takes every route down except the exempt ids below;
//    an area (`online`, `coach`, `import`) takes only its routes down. Admins pass (the viewer's role, after auth), so
//    the owner can check the site during a window. The client puts `details.notice` into `qk.system.notice()`.
//
// Areas are decided by path (EndpointDef has no `area` field): `import` = P4's accounts and import routes, `online` =
// the HTTP pairing routes (legacy matchmaking, tournament join/find-match, friend challenge create/join; P9's
// /api/queue and /api/challenges when they land), `coach` = /api/coach (P7). Webhooks, cron and internal routes are
// never gated, nor are health, the notice itself, consent, contact, feedback, return targets and search (plan §7.3): a
// provider must be able to deliver, and the public site keeps working. Pair it with the worker's IMPORT_PAUSED to stop
// the import work itself.
//
// The legacy pairing handlers (not route() yet) call `legacyMaintenanceResponse(req, path)` first thing.
import type { EndpointDef } from "@repo/contracts/http/endpoint";
import type { SystemNoticeV1 } from "@repo/contracts/http/system";
import { TOURNAMENT_ONLINE_ROUTE_IDS } from "@repo/contracts/http/tournaments.plain";
import { MAINTENANCE_COPY, noticeAffects, retryAfterSecFor, retryAtFor } from "@/lib/system/notice";
import { getActiveNotice } from "@/lib/system/notice.server";
import { ApiError } from "./api-error";
import { requestIdFrom } from "./request-id";
import { apiErrorResponse } from "./respond";

type Env = Readonly<Record<string, string | undefined>>;

/** The areas the gate knows, and the route prefixes each one covers. */
export const MAINTENANCE_AREAS = {
  import: ["/api/accounts", "/api/import"],
  online: [
    "/api/matchmaking",
    "/api/tournament/join",
    "/api/tournament/find-match",
    "/api/chess/create-game",
    "/api/chess/join",
    // Phase 9 (queue and challenges), not in this base yet: covered from the day they land.
    "/api/queue",
    "/api/challenges",
  ],
  coach: ["/api/coach"],
} as const satisfies Record<string, readonly string[]>;
export type MaintenanceArea = keyof typeof MAINTENANCE_AREAS;

/** Without MAINTENANCE_RETRY_AT the client is told to look again in five minutes. */
export const MAINTENANCE_DEFAULT_RETRY_SEC = 300;

/** Retry-After never asks for more than a day, whatever endsAt says. */
const MAX_RETRY_AFTER_SEC = 86_400;

/**
 * Registry ids a notice never takes down (plan §7.3): `webhook.*`, `internal.*`, `cron.*` (also exempt by auth mode),
 * health, the notice itself, consent, contact, feedback, return targets and search.
 */
export const MAINTENANCE_EXEMPT_IDS: readonly string[] = [
  "webhook.*",
  "internal.*",
  "cron.*",
  "health.get",
  "healthcheck.get",
  "system.notice",
  "consent.*",
  "contact.create",
  "feedback.create",
  "returnTarget.get",
  "search.*",
];

const EXEMPT_EXACT = new Set(MAINTENANCE_EXEMPT_IDS.filter((p) => !p.endsWith(".*")));
const EXEMPT_PREFIXES = MAINTENANCE_EXEMPT_IDS.filter((p) => p.endsWith(".*")).map((p) => p.slice(0, -1));

/** True for a route the notice never gates (by id, or a webhook/cron/internal auth mode). */
export function isMaintenanceExempt(spec: Pick<EndpointDef, "id" | "auth">): boolean {
  if (spec.auth === "webhook" || spec.auth === "cron" || spec.auth === "internal") return true;
  return EXEMPT_EXACT.has(spec.id) || EXEMPT_PREFIXES.some((p) => spec.id.startsWith(p));
}

/**
 * P12 (phase-12 plan §7 "Maintenance area"): route ids in an area whose PATH also serves reads, so a path prefix cannot
 * decide them: TOU-4a (join) shares TOU-3's participants path, TOU-9a (start) sits beside the public tournament reads.
 */
const AREA_BY_ID: ReadonlyMap<string, MaintenanceArea> = new Map<string, MaintenanceArea>(TOURNAMENT_ONLINE_ROUTE_IDS.map((id) => [id, "online"]));

/** The area a route belongs to (by id for the P12 rows above, else by path), or null; webhook, cron and internal routes have none. */
export function maintenanceAreaOf(spec: Pick<EndpointDef, "path" | "auth"> & { id?: string }): MaintenanceArea | null {
  if (spec.auth === "webhook" || spec.auth === "cron" || spec.auth === "internal") return null;
  const byId = spec.id === undefined ? undefined : AREA_BY_ID.get(spec.id);
  if (byId) return byId;
  for (const [area, prefixes] of Object.entries(MAINTENANCE_AREAS) as [MaintenanceArea, readonly string[]][]) {
    if (prefixes.some((p) => spec.path === p || spec.path.startsWith(`${p}/`))) return area;
  }
  return null;
}

/** The areas MAINTENANCE_AFFECTS takes down (unknown names are ignored). */
export function affectedAreas(env: Env): Set<MaintenanceArea> {
  const raw = env.MAINTENANCE_AFFECTS?.trim();
  const out = new Set<MaintenanceArea>();
  if (!raw) return out;
  for (const part of raw.split(",")) {
    const name = part.trim().toLowerCase();
    if (name in MAINTENANCE_AREAS) out.add(name as MaintenanceArea);
  }
  return out;
}

/**
 * True while MAINTENANCE_MODE makes the env fallback a notice (`active` or `scheduled`, lib/system/ops.ts envNotice).
 * MAINTENANCE_AFFECTS then names the notice's areas and belongs to the notice gate alone: P4's env gate stands aside,
 * so a *scheduled* window takes nothing down before it starts, and an active one answers with the notice's Retry-After,
 * retryAt and admin bypass (verify-2 correctness 2).
 */
export function envNoticeOwnsAffects(env: Env): boolean {
  const mode = env.MAINTENANCE_MODE?.trim().toLowerCase();
  return mode === "active" || mode === "scheduled";
}

/**
 * P4's env gate: the 503 for this route when MAINTENANCE_AFFECTS takes its area down, else null. Not while
 * MAINTENANCE_MODE is set (see envNoticeOwnsAffects).
 */
export function maintenanceError(spec: Pick<EndpointDef, "path" | "auth"> & { id?: string }, env: Env, nowMs: number): ApiError | null {
  if (envNoticeOwnsAffects(env)) return null;
  const area = maintenanceAreaOf(spec);
  if (!area || !affectedAreas(env).has(area)) return null;
  const at = env.MAINTENANCE_RETRY_AT ? Date.parse(env.MAINTENANCE_RETRY_AT) : Number.NaN;
  const retryAfterSec = Number.isFinite(at) && at > nowMs ? Math.min(MAX_RETRY_AFTER_SEC, Math.ceil((at - nowMs) / 1000)) : MAINTENANCE_DEFAULT_RETRY_SEC;
  return new ApiError("maintenance", {
    retryAfterSec,
    details: { affects: [area], ...(Number.isFinite(at) && at > nowMs ? { retryAt: new Date(at).toISOString() } : {}) },
  });
}

/**
 * P11's notice gate (pure): the 503 for this route while `notice` is active and covers it, else null. `role` is the
 * viewer's role when the route read one (`"admin"` passes).
 */
export function noticeMaintenanceError(
  spec: Pick<EndpointDef, "id" | "path" | "auth">,
  notice: SystemNoticeV1 | null,
  nowMs: number,
  role: string | null = null,
): ApiError | null {
  if (!notice || notice.mode !== "active" || isMaintenanceExempt(spec)) return null;
  if (role === "admin" || role === "ADMIN") return null;
  const area = maintenanceAreaOf(spec);
  const down = notice.affects.includes("all") || (area !== null && noticeAffects(notice, area));
  if (!down) return null;
  return new ApiError("maintenance", {
    message: MAINTENANCE_COPY.apiMessage,
    retryAfterSec: Math.min(MAX_RETRY_AFTER_SEC, retryAfterSecFor(notice, nowMs)),
    details: { retryAt: retryAtFor(notice, nowMs), notice },
  });
}

export type NoticeGateDeps = { activeNotice: () => Promise<SystemNoticeV1 | null> };

const defaultNoticeDeps: NoticeGateDeps = { activeNotice: () => getActiveNotice() };

/**
 * route()'s notice step: the 503 a route would answer during the current notice (before the admin check, which the
 * wrapper applies once it has read the viewer), or null. Exempt routes never read the notice.
 */
export async function noticeGate(
  spec: Pick<EndpointDef, "id" | "path" | "auth">,
  nowMs: number,
  deps: NoticeGateDeps = defaultNoticeDeps,
): Promise<ApiError | null> {
  if (isMaintenanceExempt(spec)) return null;
  return noticeMaintenanceError(spec, await deps.activeNotice(), nowMs);
}

/**
 * The legacy pairing handlers' gate (not route() yet): both inputs for `path` (P4's env switch, then the notice), as the
 * standard error envelope with `Retry-After`, or null to carry on. No viewer is read, so there is no admin bypass here.
 */
export async function legacyMaintenanceResponse(
  req: { headers: { get(name: string): string | null } },
  path: string,
  options: { env?: Env; nowMs?: number; deps?: NoticeGateDeps } = {},
): Promise<Response | null> {
  const env = options.env ?? process.env;
  const nowMs = options.nowMs ?? Date.now();
  const spec = { id: `legacy:${path}`, path, auth: "user" as const };
  const err = maintenanceError(spec, env, nowMs) ?? (await noticeGate(spec, nowMs, options.deps));
  return err ? apiErrorResponse(err, requestIdFrom(req.headers)) : null;
}
