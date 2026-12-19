// The admin tournament form's model (phase-12 plan §4.13, §4.14, §5.7; boards V4AdminTournaments, V4AdminTournamentCreate).
// Pure: no React, no fetch. The form (TournamentForm.tsx), the preview card, the list table and the unit tests share it.
//
// - Times: the Start field is a `datetime-local` value read in the ADMIN's time zone (`users.timeZone`, UTC when unset),
//   not the browser's, so the start an admin types is the start players see in that zone. `localToIso`/`isoToLocal`
//   convert with P10's two-pass zone arithmetic (`@repo/domain/notify/zone`, Intl only).
// - Validation: the contract's zod field schemas (`@repo/contracts/http/admin`, admin chunks only) plus the two rules
//   that need a clock or the env cap (`tournamentStartIssue`, `maxPlayersIssue`), the same functions the server runs.
//   Errors are keyed by the API field names, so a server `validation_failed` `fields` map lands on the same fields.
// - The status note: "{n} field(s) need(s) attention." / "Ready to publish." / "Published." (board `note`).
import {
  ADMIN_FORM_COPY,
  TournamentCreate,
  maxPlayersIssue,
  tournamentStartIssue,
  type AdminTournamentDetail,
  type TournamentCreateInput,
  type TournamentPatch,
} from "@repo/contracts/http/admin";
import { TOURNAMENT_MIN_PLAYERS, type TournamentClockName, type TournamentDuration, type TournamentVisibilityName } from "@repo/contracts/http/tournaments.plain";
import { timeLabel } from "@repo/game-core/rules/timeClass";
import { wallClock, zoneOrUtc, zonedToUtc } from "@repo/domain/notify/zone";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** A new start is at least this far ahead (plan §4.14; the server re-checks with its own clock). */
const MIN_LEAD_MS = 10 * MINUTE_MS;
/** Max players before the admin types anything (plan §4.14 `default`). */
export const DEFAULT_MAX_PLAYERS = 32;

export const CLOCK_OPTIONS: readonly { value: TournamentClockName; label: string }[] = [
  { value: "3+2", label: "3+2" },
  { value: "5+3", label: "5+3" },
  { value: "10+0", label: "10+0" },
];
export const DURATION_OPTIONS: readonly { value: `${TournamentDuration}`; label: string }[] = [
  { value: "30", label: "30 min" },
  { value: "60", label: "60 min" },
  { value: "90", label: "90 min" },
];
export const VISIBILITY_OPTIONS: readonly { value: TournamentVisibilityName; label: string }[] = [
  { value: "public", label: "Everyone" },
  { value: "invite", label: "Invite link only" },
];

/** One picked position: `ref` null for a snapshot whose library row is gone (edit mode only; it can only be removed). */
export type PickedPosition = { ref: string | null; label: string; fen: string };

export type TournamentFormState = {
  name: string;
  description: string;
  clock: TournamentClockName;
  durationMinutes: TournamentDuration;
  /** `YYYY-MM-DDTHH:mm` in the admin's zone ("" when cleared). */
  start: string;
  /** As typed ("" when cleared). */
  maxPlayers: string;
  positions: PickedPosition[];
  visibility: TournamentVisibilityName;
};

/** The API field names the form validates, in the order the fields appear (focus goes to the first invalid one). */
export const FORM_FIELDS = ["name", "description", "startsAt", "maxParticipants", "positionRefs"] as const;
export type FormField = (typeof FORM_FIELDS)[number];
export type FormErrors = Partial<Record<FormField, string>>;

/** The DOM id of each field's control (labels, focus, the e2e spec). */
export const FIELD_IDS: Record<FormField, string> = {
  name: "tc-name",
  description: "tc-description",
  startsAt: "tc-start",
  maxParticipants: "tc-max",
  positionRefs: "tc-positions",
};

const CLOCK_SECONDS: Record<TournamentClockName, { initialSeconds: number; incrementSeconds: number }> = {
  "3+2": { initialSeconds: 180, incrementSeconds: 2 },
  "5+3": { initialSeconds: 300, incrementSeconds: 3 },
  "10+0": { initialSeconds: 600, incrementSeconds: 0 },
};

/** "Blitz 5+3", "Rapid 10+0" (plan §8.11: the shipped label derives the time class from the clock). */
export function clockLabelOf(clock: TournamentClockName): string {
  return timeLabel(CLOCK_SECONDS[clock]);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The `datetime-local` value of an instant in `timeZone`. */
export function isoToLocal(iso: string | number, timeZone: string): string {
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const w = wallClock(t, zoneOrUtc(timeZone));
  return `${w.y}-${pad(w.m)}-${pad(w.d)}T${pad(w.h)}:${pad(w.min)}`;
}

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;

/** The ISO instant of a `datetime-local` value read in `timeZone`, or null for an empty or malformed value. */
export function localToIso(local: string, timeZone: string): string | null {
  const m = LOCAL_RE.exec(local.trim());
  if (!m) return null;
  const [y, mo, d, h, min] = m.slice(1, 6).map(Number) as [number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || min > 59) return null;
  return zonedToUtc(y, mo, d, h, min, zoneOrUtc(timeZone)).toISOString();
}

/** The default start (plan §4.14): the next round hour at least 10 minutes away, in the admin's zone. */
export function defaultStartIso(nowMs: number, timeZone: string): string {
  const zone = zoneOrUtc(timeZone);
  const w = wallClock(nowMs + MIN_LEAD_MS, zone);
  // The round hour after (now + 10 min), read on the zone's wall clock; ≥ now + 10 min by construction.
  let at = zonedToUtc(w.y, w.m, w.d, w.h, 0, zone).getTime();
  while (at < nowMs + MIN_LEAD_MS) at += HOUR_MS;
  return new Date(at).toISOString();
}

const DAY_FMT = new Map<string, Intl.DateTimeFormat>();
function fmt(timeZone: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${timeZone}|${JSON.stringify(opts)}`;
  let f = DAY_FMT.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone, ...opts });
    DAY_FMT.set(key, f);
  }
  return f;
}

function parts(at: number, timeZone: string) {
  const out: Record<string, string> = {};
  for (const p of fmt(timeZone, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at)) {
    out[p.type] = p.value;
  }
  return { weekday: out.weekday ?? "", day: out.day ?? "", month: out.month ?? "", year: out.year ?? "", time: `${out.hour ?? "00"}:${out.minute ?? "00"}` };
}

/** "Sun 2 Nov 2026 · 19:00" (the Start field's reading, plan §4.14). */
export function formatStartLong(iso: string, timeZone: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const p = parts(t, zoneOrUtc(timeZone));
  return `${p.weekday} ${p.day} ${p.month} ${p.year} · ${p.time}`;
}

function dayKey(at: number, timeZone: string): string {
  const w = wallClock(at, timeZone);
  return `${w.y}-${pad(w.m)}-${pad(w.d)}`;
}

/**
 * The list's Starts column (board V4AdminTournaments): "Today 19:00", "Tomorrow 19:00", "Sun 2 Nov 19:00" for a later
 * start, "25 Oct" for an earlier day ("25 Oct 2025" in another year). In the admin's zone.
 */
export function formatStartShort(iso: string, nowMs: number, timeZone: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const zone = zoneOrUtc(timeZone);
  const p = parts(t, zone);
  const today = dayKey(nowMs, zone);
  const day = dayKey(t, zone);
  if (day === today) return `Today ${p.time}`;
  if (day === dayKey(nowMs + DAY_MS, zone)) return `Tomorrow ${p.time}`;
  const sameYear = p.year === parts(nowMs, zone).year;
  if (day < today) return sameYear ? `${p.day} ${p.month}` : `${p.day} ${p.month} ${p.year}`;
  return sameYear ? `${p.weekday} ${p.day} ${p.month} ${p.time}` : `${p.weekday} ${p.day} ${p.month} ${p.year} ${p.time}`;
}

/** The create form before the admin types (plan §4.14 `default`): 5+3, 60 min, max 32 (≤ the cap), Everyone. */
export function defaultFormState(nowMs: number, timeZone: string, cap: number): TournamentFormState {
  return {
    name: "",
    description: "",
    clock: "5+3",
    durationMinutes: 60,
    start: isoToLocal(defaultStartIso(nowMs, timeZone), timeZone),
    maxPlayers: String(Math.max(TOURNAMENT_MIN_PLAYERS, Math.min(DEFAULT_MAX_PLAYERS, cap))),
    positions: [],
    visibility: "public",
  };
}

/** The edit form's state from ADM-8c. */
export function formStateOfDetail(d: AdminTournamentDetail, timeZone: string): TournamentFormState {
  return {
    name: d.name,
    description: d.description,
    clock: d.clock,
    durationMinutes: d.durationMinutes,
    start: isoToLocal(d.startsAt, timeZone),
    maxPlayers: d.maxParticipants === null ? "" : String(d.maxParticipants),
    positions: [...d.positions].sort((a, b) => a.order - b.order).map((p) => ({ ref: p.ref, label: p.label, fen: p.fen })),
    visibility: d.visibility,
  };
}

/** The duplicate's state (plan §4.13 "opens the create form prefilled with a new start"): the source with a new start. */
export function duplicateFormState(d: AdminTournamentDetail, nowMs: number, timeZone: string, cap: number): TournamentFormState {
  const s = formStateOfDetail(d, timeZone);
  const max = Number(s.maxPlayers);
  return {
    ...s,
    start: isoToLocal(defaultStartIso(nowMs, timeZone), timeZone),
    maxPlayers: String(Number.isInteger(max) && max >= TOURNAMENT_MIN_PLAYERS ? Math.min(max, cap) : Math.min(DEFAULT_MAX_PLAYERS, cap)),
    positions: s.positions.filter((p) => p.ref !== null),
  };
}

/** The integer the Max players field holds, or NaN. */
export function maxPlayersOf(raw: string): number {
  const t = raw.trim();
  return /^\d{1,4}$/.test(t) ? Number(t) : Number.NaN;
}

const firstMessage = (r: { success: boolean; error?: { issues: { message: string }[] } }): string | null =>
  r.success ? null : (r.error?.issues[0]?.message ?? null);

/**
 * Every field error of the form at `nowMs` (the client's clock; the server re-checks with its own). `players` is the
 * edit floor (max players ≥ the players already in). Keys are the API field names.
 */
export function validateForm(form: TournamentFormState, opts: { nowMs: number; timeZone: string; cap: number; players?: number }): FormErrors {
  const errors: FormErrors = {};
  const name = firstMessage(TournamentCreate.shape.name.safeParse(form.name));
  if (name) errors.name = name;
  const description = firstMessage(TournamentCreate.shape.description.unwrap().safeParse(form.description));
  if (description) errors.description = description;
  const startIso = localToIso(form.start, opts.timeZone);
  const start = tournamentStartIssue(startIso ?? "", opts.nowMs);
  if (start) errors.startsAt = start.message;
  const max = maxPlayersIssue(maxPlayersOf(form.maxPlayers), opts.cap, opts.players ?? 0);
  if (max) errors.maxParticipants = max.message;
  if (form.positions.length === 0) errors.positionRefs = ADMIN_FORM_COPY.tournamentPositions;
  else if (form.positions.length > 10) errors.positionRefs = ADMIN_FORM_COPY.tournamentPositionsMax;
  return errors;
}

/** The fields with an error, in form order. */
export function invalidFields(errors: FormErrors): FormField[] {
  return FORM_FIELDS.filter((f) => typeof errors[f] === "string" && errors[f] !== "");
}

/** The status note (board `note`, plan §4.14). */
export function statusNote(errorCount: number, published: boolean): string {
  if (published) return "Published.";
  if (errorCount > 0) return `${errorCount} ${errorCount === 1 ? "field needs" : "fields need"} attention.`;
  return "Ready to publish.";
}

/** ADM-8b's body (after `validateForm` passed). */
export function createBodyOf(form: TournamentFormState, timeZone: string): TournamentCreateInput {
  return {
    name: form.name.trim(),
    description: form.description.trim(),
    clock: form.clock,
    durationMinutes: form.durationMinutes,
    startsAt: localToIso(form.start, timeZone) ?? "",
    maxParticipants: maxPlayersOf(form.maxPlayers),
    positionRefs: form.positions.flatMap((p) => (p.ref ? [p.ref] : [])),
    visibility: form.visibility,
  };
}

const refsOf = (ps: readonly PickedPosition[]) => ps.map((p) => p.ref ?? "∅").join(",");

/**
 * ADM-8d's body: only what changed (plan §4.14 edit mode: name, description, start, max players, positions, visibility).
 * Empty object = nothing to save. Positions are sent whole when their set or order changed.
 */
export function patchBodyOf(before: TournamentFormState, after: TournamentFormState, timeZone: string): TournamentPatch {
  const p: TournamentPatch = {};
  if (after.name.trim() !== before.name.trim()) p.name = after.name.trim();
  if (after.description.trim() !== before.description.trim()) p.description = after.description.trim();
  if (after.start !== before.start) p.startsAt = localToIso(after.start, timeZone) ?? "";
  if (after.maxPlayers.trim() !== before.maxPlayers.trim()) p.maxParticipants = maxPlayersOf(after.maxPlayers);
  if (refsOf(after.positions) !== refsOf(before.positions)) p.positionRefs = after.positions.flatMap((x) => (x.ref ? [x.ref] : []));
  if (after.visibility !== before.visibility) p.visibility = after.visibility;
  return p;
}

/** A server `validation_failed` `fields` map, keyed to the form's fields (unknown keys are dropped). */
export function serverFieldErrors(fields: Record<string, string>): FormErrors {
  const out: FormErrors = {};
  for (const f of FORM_FIELDS) {
    const msg = fields[f] ?? Object.entries(fields).find(([k]) => k.startsWith(`${f}.`))?.[1];
    if (typeof msg === "string" && msg) out[f] = msg;
  }
  return out;
}

/** "Blitz 5+3 · 60-minute arena · up to 32 players · 5 positions" (the preview card, plan §4.14). */
export function previewLine(form: Pick<TournamentFormState, "clock" | "durationMinutes" | "maxPlayers" | "positions">): string {
  const max = maxPlayersOf(form.maxPlayers);
  const n = form.positions.length;
  return [
    clockLabelOf(form.clock),
    `${form.durationMinutes}-minute arena`,
    Number.isFinite(max) ? `up to ${max} players` : "up to — players",
    `${n} ${n === 1 ? "position" : "positions"}`,
  ].join(" · ");
}

/** A picked position's label from an admin position row ("Byrne vs Fischer, 1956" style; ≤ 80). */
export function pickLabelOf(row: { title: string | null; event: string | null; year: number | null; legend: { name: string } | null }): string {
  if (row.title?.trim()) return row.title.trim().slice(0, 80);
  const where = [row.event?.trim(), row.year ? String(row.year) : null].filter(Boolean).join(" ");
  return ([row.legend?.name, where].filter(Boolean).join(", ") || "Untitled position").slice(0, 80);
}

/** Moves item `i` by `delta` (−1 up, +1 down); out of range → unchanged. */
export function moveItem<T>(list: readonly T[], i: number, delta: -1 | 1): T[] {
  const j = i + delta;
  if (i < 0 || i >= list.length || j < 0 || j >= list.length) return [...list];
  const next = [...list];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

/** Where the list's Open goes: results for a finished arena, the room otherwise. */
export function openPathOf(row: { slug: string; phase: string }): string {
  const base = `/t/${encodeURIComponent(row.slug)}`;
  return row.phase === "completed" ? `${base}/results` : base;
}

/** Which row actions apply to a tournament in `phase` (plan §4.13 overflow menu). */
export function rowActionsOf(row: { phase: string; players: number }): {
  edit: boolean;
  start: boolean;
  end: boolean;
  cancel: boolean;
  cancelNeedsVerification: boolean;
} {
  const before = row.phase === "scheduled" || row.phase === "lobby";
  return {
    edit: before,
    start: row.phase === "lobby",
    end: row.phase === "live",
    cancel: before || row.phase === "live",
    cancelNeedsVerification: row.players > 0,
  };
}
