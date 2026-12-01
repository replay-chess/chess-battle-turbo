// The maintenance notice, pure parts (phase-11 plan S20, §8.12, D10; owner WP-F). Shared by the server (route-wrapper
// gate, middleware gate, GET /api/system/notice), the static /maintenance page and the `(app)` banner, so it imports
// types only: no zod, no React, no env, no clock (every function takes `now`).
//
//   left  = max(0, endsAt - now)       → "mm:ss" under an hour, else "h:mm:ss"; never negative
//   pct   = clamp((now - startsAt) / (endsAt - startsAt), 0, 1)
//   "Back around 14:00 UTC (19:30 your time)" = Intl en-GB 2-digit hour/minute in UTC + the viewer's zone
//   Retry-After = max(60, ceil(left / 1000))
import type { NoticeArea, NoticeMode, SystemNoticeV1 } from "@repo/contracts/http/system";

export type { NoticeArea, NoticeMode, SystemNoticeV1 };

/** Same value as `NOTICE_RESOLVED_GRACE_MS` in @repo/contracts/http/system (kept here so no zod reaches a client). */
export const NOTICE_RESOLVED_GRACE_MS = 10 * 60 * 1000;
/** A `scheduled` notice shows the shell banner from this long before it starts (sys Q6, decision Q17). */
export const SCHEDULED_BANNER_WINDOW_MS = 24 * 60 * 60 * 1000;
/** /maintenance polls the notice this often, only after the countdown reached 0 and only while visible. */
export const NOTICE_POLL_MS = 15_000;
/** The `(app)` client refetches the notice on `visibilitychange` at most this often. */
export const NOTICE_REFRESH_MIN_MS = 5 * 60_000;
/** The countdown is announced politely this often (the timer itself is `aria-live="off"`). */
export const COUNTDOWN_ANNOUNCE_MS = 5 * 60_000;
/** Retry-After never asks for less than a minute. */
export const MIN_RETRY_AFTER_SEC = 60;
/** The notice path (registry `system.notice`; a unit test keeps the two equal). */
export const NOTICE_PATH = "/api/system/notice";

const NOTICE_MODES: ReadonlySet<string> = new Set(["scheduled", "active", "resolved"]);
const AREAS: ReadonlySet<string> = new Set(["all", "online", "coach", "import"]);

/**
 * A notice-shaped value, or null. A shape check only (the server parses with `SystemNoticeV1`); the static page and the
 * socket handler use it to refuse anything malformed without shipping zod.
 */
export function noticeOf(value: unknown): SystemNoticeV1 | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const n = value as Record<string, unknown>;
  if (n.v !== 1 || typeof n.id !== "string" || n.id.length === 0 || n.id.length > 40) return null;
  if (typeof n.mode !== "string" || !NOTICE_MODES.has(n.mode)) return null;
  if (typeof n.startsAt !== "string" || !Number.isFinite(Date.parse(n.startsAt))) return null;
  if (typeof n.endsAt !== "string" || !Number.isFinite(Date.parse(n.endsAt))) return null;
  if (typeof n.message !== "string" || n.message.length > 200) return null;
  if (!Array.isArray(n.affects) || n.affects.length === 0 || !n.affects.every((a) => typeof a === "string" && AREAS.has(a))) return null;
  if (n.statusUrl !== undefined && (typeof n.statusUrl !== "string" || !/^https?:\/\//.test(n.statusUrl))) return null;
  return value as SystemNoticeV1;
}

/** The notice as served: `null` when absent or `resolved` more than the grace after its end (contract A6). */
export function liveNotice(notice: SystemNoticeV1 | null | undefined, nowMs: number): SystemNoticeV1 | null {
  if (!notice) return null;
  if (notice.mode === "resolved" && nowMs - Date.parse(notice.endsAt) > NOTICE_RESOLVED_GRACE_MS) return null;
  return notice;
}

/** True when an active notice takes `area` down (`all` takes everything down). */
export function noticeAffects(notice: SystemNoticeV1 | null | undefined, area: NoticeArea): boolean {
  if (!notice || notice.mode !== "active") return false;
  return notice.affects.includes("all") || notice.affects.includes(area);
}

/** ms left until `endsAt` (never negative). */
export function msLeft(notice: Pick<SystemNoticeV1, "endsAt">, nowMs: number): number {
  const end = Date.parse(notice.endsAt);
  return Number.isFinite(end) ? Math.max(0, end - nowMs) : 0;
}

/** "mm:ss" under an hour, "h:mm:ss" from an hour (§8.12). Negative or NaN input reads as 00:00. */
export function formatLeft(ms: number): string {
  const total = Number.isFinite(ms) && ms > 0 ? Math.ceil(ms / 1000) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${String(m).padStart(2, "0")}:${ss}`;
}

/** Elapsed share of the window, 0..1. */
export function windowProgress(notice: Pick<SystemNoticeV1, "startsAt" | "endsAt">, nowMs: number): number {
  const start = Date.parse(notice.startsAt);
  const end = Date.parse(notice.endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return nowMs >= end ? 1 : 0;
  return Math.min(1, Math.max(0, (nowMs - start) / (end - start)));
}

/** `Retry-After` seconds for a 503 during the window: max(60, ceil(left / 1000)). */
export function retryAfterSecFor(notice: Pick<SystemNoticeV1, "endsAt">, nowMs: number): number {
  return Math.max(MIN_RETRY_AFTER_SEC, Math.ceil(msLeft(notice, nowMs) / 1000));
}

/** When a client should try again: `endsAt` while it is ahead, else one Retry-After from now. */
export function retryAtFor(notice: Pick<SystemNoticeV1, "endsAt">, nowMs: number): string {
  const end = Date.parse(notice.endsAt);
  return new Date(Number.isFinite(end) && end > nowMs ? end : nowMs + MIN_RETRY_AFTER_SEC * 1000).toISOString();
}

function hhmm(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(at);
}

/** The viewer's zone, or UTC where Intl cannot tell. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * "14:00 UTC (19:30 your time)"; just "14:00 UTC" when the viewer's clock reads UTC anyway. `timeZone` defaults to the
 * viewer's (tests pass a fixed one).
 */
export function timeLabel(iso: string, timeZone: string = viewerTimeZone()): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return "";
  const utc = hhmm(at, "UTC");
  let local: string;
  try {
    local = hhmm(at, timeZone);
  } catch {
    return `${utc} UTC`;
  }
  return local === utc ? `${utc} UTC` : `${utc} UTC (${local} your time)`;
}

/** Just the UTC wall time, "14:00 UTC". */
export function utcLabel(iso: string): string {
  const at = new Date(iso);
  return Number.isFinite(at.getTime()) ? `${hhmm(at, "UTC")} UTC` : "";
}

function dayKey(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(at);
}

/** "today" / "tomorrow" / "on Fri 20 Nov" in the viewer's zone. */
export function dayWord(iso: string, nowMs: number, timeZone: string = viewerTimeZone()): string {
  const at = new Date(iso);
  let zone = timeZone;
  try {
    dayKey(at, zone);
  } catch {
    zone = "UTC";
  }
  if (dayKey(at, zone) === dayKey(new Date(nowMs), zone)) return "today";
  if (dayKey(at, zone) === dayKey(new Date(nowMs + 24 * 60 * 60 * 1000), zone)) return "tomorrow";
  return `on ${new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: zone }).format(at)}`;
}

/** What comes back when the window ends, from the notice's areas (the page's footnote). */
export function areasComeBackLabel(affects: readonly NoticeArea[]): string {
  if (affects.includes("all")) return "Online play, challenges and the coach come back";
  const parts: string[] = [];
  if (affects.includes("online")) parts.push("Online play and challenges");
  if (affects.includes("coach")) parts.push(parts.length ? "the coach" : "The coach");
  if (affects.includes("import")) parts.push(parts.length ? "game imports" : "Game imports");
  if (parts.length === 0) return "Everything comes back";
  const joined = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  const singular = parts.length === 1 && parts[0] === "The coach";
  return `${joined} ${singular ? "comes" : "come"} back`;
}

/** Copy of the S20 page and banners (board V3Maintenance; plan §4 S20). */
export const MAINTENANCE_COPY = {
  chip: "Scheduled maintenance",
  title: "ReplayChess Is Getting an Upgrade",
  safe: "Nothing you’ve played or saved is affected.",
  until: "until we’re back",
  timerLabel: "Time until we are back",
  overrun: "Taking longer than planned. Check the status page.",
  overrunNoStatus: "Taking longer than planned. We’ll be back shortly.",
  backTitle: "We’re Back",
  backLead: "Maintenance is over. Reload to pick up where you left off.",
  reload: "Reload",
  playBot: "Play vs bot offline",
  status: "Status page",
  stillWorks: "Still works on this device",
  bank: "Mistake Bank",
  lessons: "Legend Lessons",
  bot: "Play vs bot",
  botSub: "Not rated while we’re away",
  checking: "Checking the status…",
  /** The 503 message (plan §7.3 maintenance gate). */
  apiMessage: "ReplayChess is getting an upgrade.",
  /** P9/P12 toast on a `maintenance` socket ack. */
  refusedToast: "Online play is paused for maintenance.",
} as const;

/** "Back around 14:00 UTC (19:30 your time)." */
export function backAroundLine(notice: Pick<SystemNoticeV1, "endsAt">, timeZone?: string): string {
  return `Back around ${timeLabel(notice.endsAt, timeZone)}.`;
}

/** "Online play, challenges and the coach come back at 14:00 UTC." */
export function footnoteLine(notice: Pick<SystemNoticeV1, "endsAt" | "affects">): string {
  return `${areasComeBackLabel(notice.affects)} at ${utcLabel(notice.endsAt)}.`;
}

/** The socket refusal toast: "Online play is paused for maintenance. Back around 14:00 UTC." */
export function refusedToastLine(retryAt: string | null): string {
  return retryAt ? `${MAINTENANCE_COPY.refusedToast} Back around ${utcLabel(retryAt)}.` : MAINTENANCE_COPY.refusedToast;
}

/** The S20 page state: counting down, past `endsAt` while still active, or over (resolved / no notice). */
export type MaintenancePageState = "loading" | "countdown" | "overrun" | "back";

export function maintenancePageState(notice: SystemNoticeV1 | null | undefined, loaded: boolean, nowMs: number): MaintenancePageState {
  if (!loaded) return "loading";
  if (!notice || notice.mode === "resolved") return "back";
  if (notice.mode === "scheduled" && Date.parse(notice.startsAt) > nowMs) return "back";
  return msLeft(notice, nowMs) > 0 ? "countdown" : "overrun";
}

/** The shell banner for a notice, or null: `active` (any area), `scheduled` within 24 h of its start, `resolved` (grace). */
export type NoticeBannerKind = "scheduled" | "active" | "resolved";

export function noticeBannerKind(notice: SystemNoticeV1 | null | undefined, nowMs: number): NoticeBannerKind | null {
  const live = liveNotice(notice, nowMs);
  if (!live) return null;
  if (live.mode === "active") return "active";
  if (live.mode === "resolved") return nowMs - Date.parse(live.endsAt) <= NOTICE_RESOLVED_GRACE_MS ? "resolved" : null;
  const startsIn = Date.parse(live.startsAt) - nowMs;
  return startsIn <= SCHEDULED_BANNER_WINDOW_MS && msLeft(live, nowMs) > 0 ? "scheduled" : null;
}

/** The banner sentence for a kind (S20 scheduled copy; the active one names what is paused). */
export function noticeBannerText(kind: NoticeBannerKind, notice: SystemNoticeV1, nowMs: number, timeZone?: string): string {
  switch (kind) {
    case "scheduled":
      return `Scheduled maintenance ${dayWord(notice.startsAt, nowMs, timeZone)} at ${timeLabel(notice.startsAt, timeZone)}. Games in progress will resume.`;
    case "active": {
      const what = notice.affects.includes("all") ? "ReplayChess is getting an upgrade" : `${pausedLabel(notice.affects)} paused for maintenance`;
      return `${what}. Back around ${timeLabel(notice.endsAt, timeZone)}.`;
    }
    case "resolved":
      return "Maintenance is over. Everything is back.";
  }
}

function pausedLabel(affects: readonly NoticeArea[]): string {
  const parts: string[] = [];
  if (affects.includes("online")) parts.push("Online play");
  if (affects.includes("coach")) parts.push(parts.length ? "the coach" : "The coach");
  if (affects.includes("import")) parts.push(parts.length ? "game imports" : "Game imports");
  if (parts.length === 0) return "Some features are";
  const joined = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  const singular = parts.length === 1 && parts[0] !== "Game imports";
  return `${joined} ${singular ? "is" : "are"}`;
}

/** sessionStorage key of a dismissed banner (per notice id and kind, so the active banner still shows). */
export function dismissKey(notice: Pick<SystemNoticeV1, "id">, kind: NoticeBannerKind): string {
  return `rc-notice-dismissed:${notice.id}:${kind}`;
}
