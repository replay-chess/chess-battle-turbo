// The tournament schedule the socket arms its timers from (phase-12 plan §7.4 INT-9, §7.5 WS-7, §7.8, D12-10, D-E):
//
//   loadScheduleItems(db, scope, now)   ONE statement: every engine tournament (slug set) of the scope as ScheduleItem
//                                       (`all`: every LOBBY one starting within 7 days and every ACTIVE one; `slugs`:
//                                       those slugs while LOBBY or ACTIVE)
//   getSchedule(now)                    INT-9's body from the Data Cache (`tournaments-schedule`, 3,600 s, tag
//                                       `tournaments:schedule`): the socket's hourly re-sync is a cache hit unless a
//                                       tournament changed (every lifecycle write revalidates the tag)
//   pushSchedule(slugs, removed)        WS-7 `POST /internal/tournaments/schedule` through internalFetch (kid `web`),
//                                       from `after()` on create, edit, start, end, cancel, duplicate, finalize and TH-1
//
// Only tournaments with a slug are listed (D-E: legacy rows get one only from backfill B7), so the scheduler never
// auto-starts, delays or cancels a tournament a legacy admin runs by hand. While the socket's TOURNAMENT_ENGINE is off
// it answers WS-7 with 202 `{ armed: 0 }`. pushSchedule never throws: a lost push is healed by the hourly re-sync.
//
// Server code without `import "server-only"` (the tsx route walkers load the route modules that import this).
import {
  SCHEDULE_HORIZON_MS,
  SCHEDULE_PUSH_MAX,
  ScheduleUpsertResult,
  TOURNAMENT_INTERNAL_PATHS,
  type ScheduleItem,
} from "@repo/contracts/internal/tournaments";
import { TOURNAMENTS_SCHEDULE_TAG } from "@repo/contracts/http/tournaments";
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import { epochMs, isoOf, msOf, utcTs } from "@repo/domain/tournaments/dto";
import { clockSpecOf, maxGameSec, tournamentClockKey } from "@repo/domain/tournaments/limits";
import { getRouteDeps } from "@/lib/api/context";
import { internalFetch } from "@/lib/internal/fetch";

export const SCHEDULE_CACHE_SEC = 3_600;
export const SCHEDULE_PUSH_TIMEOUT_MS = 4_000;

export type ScheduleScope = { kind: "all" } | { kind: "slugs"; slugs: readonly string[] };

export function scheduleItemsSql(scope: ScheduleScope, now: Date): Prisma.Sql {
  const where =
    scope.kind === "all"
      ? Prisma.sql`(t.status = 'ACTIVE' OR (t.status = 'LOBBY' AND t."scheduledStartAt" <= ${utcTs(new Date(now.getTime() + SCHEDULE_HORIZON_MS))}))`
      : Prisma.sql`t.status IN ('LOBBY', 'ACTIVE') AND t.slug = ANY(${[...scope.slugs]}::text[])`;
  return Prisma.sql`
    SELECT t.id::text AS id, t.slug, t."referenceId" AS ref, t.status::text AS status, t.name,
           ${epochMs('t."scheduledStartAt"')} AS "startsAtMs", ${epochMs('t."endsAt"')} AS "endsAtMs",
           ${epochMs('t."lobbyOpensAt"')} AS "lobbyOpensAtMs", ${epochMs('t."lateJoinUntil"')} AS "lateJoinUntilMs",
           t."durationMinutes", t."initialTimeSeconds" AS "initialSeconds", t."incrementSeconds", t."startDelays",
           t."participantCount", t."maxParticipants",
           (SELECT json_agg(json_build_object('order', tp."order", 'fen', tp.fen, 'label', tp.label) ORDER BY tp."order")
              FROM tournament_positions tp WHERE tp."tournamentId" = t.id) AS positions
      FROM tournaments t
     WHERE t.slug IS NOT NULL AND ${where}
     ORDER BY t."scheduledStartAt", t.id
     LIMIT 200`;
}

type Row = {
  id: string;
  slug: string;
  ref: string;
  status: string;
  name: string;
  startsAtMs: unknown;
  endsAtMs: unknown;
  lobbyOpensAtMs: unknown;
  lateJoinUntilMs: unknown;
  durationMinutes: number;
  initialSeconds: number;
  incrementSeconds: number;
  startDelays: number;
  participantCount: number;
  maxParticipants: number | null;
  positions: { order: number; fen: string; label: string }[] | null;
};

/**
 * A row as ScheduleItem, or null when it cannot be armed (no clock time, no position). A clock outside the presets (a
 * legacy tournament's 5+0 after B7) is armed with `preset` null: the socket plays it from the seconds, so the arena
 * still starts and pairs instead of being cancelled as stale (verify-2 correctness 3).
 */
export function scheduleItemOf(r: Row): ScheduleItem | null {
  const tc = { initialSeconds: Number(r.initialSeconds), incrementSeconds: Number(r.incrementSeconds) };
  const preset = tournamentClockKey(tc);
  const positions = (r.positions ?? []).map((p) => ({ order: Number(p.order), fen: p.fen, label: String(p.label).slice(0, 80) }));
  const startsAt = msOf(r.startsAtMs);
  const timed = Number.isInteger(tc.initialSeconds) && tc.initialSeconds >= 1 && Number.isInteger(tc.incrementSeconds) && tc.incrementSeconds >= 0;
  if (!timed || positions.length === 0 || startsAt === null) return null;
  const endsAt = msOf(r.endsAtMs);
  const lateJoinUntil = msOf(r.lateJoinUntilMs);
  const max = r.maxParticipants === null || r.maxParticipants === undefined ? null : Number(r.maxParticipants);
  return {
    v: 1,
    slug: r.slug,
    ref: r.ref,
    id: String(r.id),
    status: r.status === "ACTIVE" ? "active" : "lobby",
    name: String(r.name).slice(0, 100),
    startsAt: isoOf(startsAt),
    endsAt: endsAt === null ? null : isoOf(endsAt),
    lobbyOpensAt: isoOf(msOf(r.lobbyOpensAtMs) ?? startsAt - 60 * 60_000),
    lateJoinUntil: lateJoinUntil === null ? null : isoOf(lateJoinUntil),
    durationMinutes: Number(r.durationMinutes),
    positions: positions.slice(0, 10),
    clock: { preset, initialSeconds: tc.initialSeconds, incrementSeconds: tc.incrementSeconds },
    pool: clockSpecOf(tc).pool,
    maxGameSec: maxGameSec(tc),
    startDelays: Math.min(1, Math.max(0, Number(r.startDelays ?? 0))),
    participantCount: Math.max(0, Number(r.participantCount ?? 0)),
    maxParticipants: max !== null && max >= 2 ? max : null,
  };
}

export async function loadScheduleItems(db: SqlClient, scope: ScheduleScope, now: Date): Promise<ScheduleItem[]> {
  if (scope.kind === "slugs" && scope.slugs.length === 0) return [];
  const rows = await db.$queryRaw<Row[]>(scheduleItemsSql(scope, now));
  return rows.map(scheduleItemOf).filter((x): x is ScheduleItem => x !== null);
}

async function defaultDb(): Promise<SqlClient> {
  const [{ rawDb }, { prisma }] = await Promise.all([import("@/lib/games/snapshot.server"), import("@/lib/prisma")]);
  return rawDb(prisma);
}

/** INT-9: the schedule from the Data Cache (one statement on a miss). */
export async function getSchedule(now: Date, db?: SqlClient): Promise<ScheduleItem[]> {
  const conn = db ?? (await defaultDb());
  const deps = getRouteDeps();
  return deps.dataCache(() => loadScheduleItems(conn, { kind: "all" }, now), ["tournaments-schedule", "v1"], {
    tags: [TOURNAMENTS_SCHEDULE_TAG],
    revalidate: SCHEDULE_CACHE_SEC,
  })();
}

// ── WS-7 ────────────────────────────────────────────────────────────────────────────────────────────────────────────
let fetchImpl: typeof fetch | undefined;

/** Test seam: the transport of the WS-7 push; returns a restore function. */
export function setSchedulePushTransport(next: typeof fetch | undefined): () => void {
  const previous = fetchImpl;
  fetchImpl = next;
  return () => {
    fetchImpl = previous;
  };
}

function log(message: string, context: Record<string, string | number>): void {
  try {
    getRouteDeps().log("warn", message, context);
  } catch {
    // Outside a request.
  }
}

export type RemovedItem = { slug: string; reason: "cancelled" | "finalized" };

/**
 * Pushes the current schedule items of `slugs` (and the removed ones) to the socket. Returns `armed` from the 202, or
 * null when the push failed (logged; the hourly re-sync heals it). Never throws.
 */
export async function pushSchedule(
  input: { slugs: readonly string[]; removed?: readonly RemovedItem[]; now: Date },
  db?: SqlClient,
): Promise<number | null> {
  try {
    const items = input.slugs.length ? await loadScheduleItems(db ?? (await defaultDb()), { kind: "slugs", slugs: input.slugs }, input.now) : [];
    const removed = (input.removed ?? []).slice(0, SCHEDULE_PUSH_MAX);
    if (items.length === 0 && removed.length === 0) return 0;
    const body = { v: 1 as const, items: items.slice(0, SCHEDULE_PUSH_MAX), ...(removed.length ? { removed } : {}) };
    const res = await internalFetch(TOURNAMENT_INTERNAL_PATHS.socketSchedule, {
      body,
      timeoutMs: SCHEDULE_PUSH_TIMEOUT_MS,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      log("tournament.schedule_push_refused", { status: res.status });
      return null;
    }
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    const data = json && typeof json === "object" && "data" in json ? (json as { data: unknown }).data : json;
    const parsed = ScheduleUpsertResult.safeParse(data);
    return parsed.success ? parsed.data.armed : 0;
  } catch (err) {
    log("tournament.schedule_push_failed", { error: err instanceof Error ? err.name : "unknown" });
    return null;
  }
}
