// The maintenance notice on the socket server (phase-11 plan §7.5, D10, D17; owner P11 WP-F).
//
// - `currentNotice`: kept in memory per server (keyed by its socket.io `Server`, so test servers in one process never
//   share it). Set by the signed ops broadcast `{ v: 1, type: "notice", notice }` (src/http/broadcast.ts), restored at
//   boot from the web app's CDN-cached `GET /api/system/notice` (`restoreNotice`, once; a failure leaves `null`, logged).
// - `applyNotice()`: sets it and sends `system:notice` to EVERY socket (members, user-room-only `ent=false` sockets and
//   spectators alike: `io.emit`), `null` clearing it.
// - `maintenanceGuard(io)`: while the notice is `active` and covers `all` or `online`, a NEW pairing is refused with the
//   ack `{ ok: false, code: "maintenance", message, retryAfterMs }` (legacy `join_tournament_lobby` here; P9's
//   `queue:join` and challenge accept and P12's `tournament:find_match` call it when they land). Running games,
//   reconnects and game commands never call it.
import { SystemNoticeV1, type NoticeArea } from "@repo/contracts/http/system";
import type { AckError } from "@repo/contracts/socket/commands";
import type { Logger } from "../ports";

/** The socket event every open tab listens to (CT/socket/system.ts). */
export const SYSTEM_NOTICE_EVENT = "system:notice";
/** The web app path the boot restore reads (registry `system.notice`). */
export const NOTICE_PATH = "/api/system/notice";
/** The boot restore gives up after this long (the server starts without a notice, logged). */
export const RESTORE_TIMEOUT_MS = 5_000;
/** Retry hints never ask for less than a minute. */
export const MIN_RETRY_AFTER_MS = 60_000;
export const MAINTENANCE_ACK_MESSAGE = "Online play is paused for maintenance.";

/** The notice holder of one server. */
export class NoticeState {
  private current: SystemNoticeV1 | null = null;
  private writes = 0;
  get(): SystemNoticeV1 | null {
    return this.current;
  }
  set(notice: SystemNoticeV1 | null): void {
    this.current = notice;
    this.writes += 1;
  }
  /** How many times the notice was set: a reader that started before a newer write can tell (`setIfUnchangedSince`). */
  get revision(): number {
    return this.writes;
  }
  /** Sets the notice only if nothing set it since `revision`; false when a newer value is kept. */
  setIfUnchangedSince(revision: number, notice: SystemNoticeV1 | null): boolean {
    if (this.writes !== revision) return false;
    this.set(notice);
    return true;
  }
}

const states = new WeakMap<object, NoticeState>();

/** The notice holder of the server that owns `io` (created on first use). */
export function noticeStateFor(io: object): NoticeState {
  let state = states.get(io);
  if (!state) {
    state = new NoticeState();
    states.set(io, state);
  }
  return state;
}

/** The notice this server acts on, or null. */
export function currentNotice(io: object): SystemNoticeV1 | null {
  return noticeStateFor(io).get();
}

/** True while an active notice takes `area` down (`all` takes everything down). */
export function noticeCovers(notice: SystemNoticeV1 | null, area: NoticeArea): boolean {
  return Boolean(notice && notice.mode === "active" && (notice.affects.includes("all") || notice.affects.includes(area)));
}

/** The refusal ack for a new pairing during an `online` window, or null. */
export function maintenanceAckFor(notice: SystemNoticeV1 | null, nowMs: number): AckError | null {
  if (!noticeCovers(notice, "online")) return null;
  const end = Date.parse(notice!.endsAt);
  const retryAfterMs = Math.max(MIN_RETRY_AFTER_MS, Number.isFinite(end) ? end - nowMs : 0);
  return { ok: false, code: "maintenance", message: MAINTENANCE_ACK_MESSAGE, retryAfterMs: Math.round(retryAfterMs) };
}

/** P9/P12 and the legacy lobby: call before starting a new pairing; a non-null result is the ack to send. */
export function maintenanceGuard(io: object, nowMs: number = Date.now()): AckError | null {
  return maintenanceAckFor(currentNotice(io), nowMs);
}

/** The broadcast target: anything with `emit` and an engine client count (socket.io's Server). */
export interface NoticeIo {
  emit(event: string, payload: unknown): unknown;
  engine?: { clientsCount?: number };
}

/** Sets the notice and tells every connected socket. Returns how many sockets were connected. */
export function applyNotice(io: NoticeIo, notice: SystemNoticeV1 | null): number {
  noticeStateFor(io).set(notice);
  io.emit(SYSTEM_NOTICE_EVENT, notice);
  return io.engine?.clientsCount ?? 0;
}

export type RestoreDeps = {
  webAppUrl: string | null;
  log: Pick<Logger, "info" | "warn">;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

/**
 * Boot restore: reads the web app's notice once and keeps it (no emit: nobody is connected yet). Never throws; any
 * failure (no WEB_APP_URL, network, status, an invalid body) leaves `null` and logs a warning.
 *
 * The server already listens while the read runs (up to RESTORE_TIMEOUT_MS), and the answer is the CDN-cached GET
 * (possibly minutes old). A signed ops broadcast that lands in between is newer, so the restore keeps it and drops its
 * own answer (FIX-1, verify-1 correctness 1: the late answer used to overwrite an `online` window and pairing resumed).
 * The return value is what the read said, whether or not it was applied.
 */
export async function restoreNotice(io: object, deps: RestoreDeps): Promise<SystemNoticeV1 | null> {
  const base = deps.webAppUrl?.replace(/\/+$/, "");
  if (!base) {
    deps.log.warn("notice restore skipped: WEB_APP_URL is not set");
    return null;
  }
  const doFetch = deps.fetchImpl ?? fetch;
  const state = noticeStateFor(io);
  const startedAt = state.revision;
  const keep = (notice: SystemNoticeV1 | null): boolean => {
    if (state.setIfUnchangedSince(startedAt, notice)) return true;
    deps.log.info("notice restore not applied: a broadcast set the notice while the read ran");
    return false;
  };
  try {
    const res = await doFetch(`${base}${NOTICE_PATH}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(deps.timeoutMs ?? RESTORE_TIMEOUT_MS),
    });
    if (!res.ok) {
      deps.log.warn("notice restore failed", { status: res.status });
      return null;
    }
    const body = (await res.json()) as { data?: { notice?: unknown } } | null;
    const raw = body?.data?.notice ?? null;
    if (raw === null) {
      if (keep(null)) deps.log.info("notice restored", { notice: "none" });
      return null;
    }
    const parsed = SystemNoticeV1.safeParse(raw);
    if (!parsed.success) {
      deps.log.warn("notice restore failed", { reason: "invalid_notice" });
      return null;
    }
    if (keep(parsed.data)) deps.log.info("notice restored", { id: parsed.data.id, mode: parsed.data.mode, affects: parsed.data.affects.join(",") });
    return parsed.data;
  } catch (error) {
    deps.log.warn("notice restore failed", { reason: error instanceof Error ? error.name : "unknown" });
    return null;
  }
}
