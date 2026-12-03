// The pure rules of Settings › Account and the Delete account modal (phase-10 plan §4.12, §4.13, §5.2 "Settings ›
// Account", "Delete account modal", §5.5). Client-safe and zod-free: the contract constants it needs are copied here
// as plain values and pinned equal to @repo/contracts/http/account by model.test.ts (that module carries zod schemas,
// which never ship to the client, AP-12).
import type { DeletionPreview, ExportStatusDTO, UsernameAvailability } from "@repo/contracts/http/account";
import { checkUsernameFormat, normaliseUsernameInput, usernameKeyOf } from "@repo/contracts/http/profile.rules";
import type { FallbackSchedule } from "@/lib/realtime/fallback-interval";
import { ACCOUNT_COPY as C, DELETE_COPY as D, shortDate, type DateFmt, type DeleteBlocker } from "./copy";

/** `EXPORT_POLL_MS` of the contract: 10 s ×6, then 30 s, stop after 30 min (§5.5). */
export const EXPORT_POLL = { first: 10_000, firstCount: 6, then: 30_000, stopAfter: 30 * 60_000 } as const;
/** The deletion blockers in the modal's order (the contract's `DELETION_BLOCKERS`). */
export const DELETE_BLOCKERS = ["in_game", "last_admin", "hosting_tournament"] as const satisfies readonly DeleteBlocker[];
/** `?modal=delete-account` (§4.13). */
export const DELETE_MODAL_PARAM = "modal";
export const DELETE_MODAL_VALUE = "delete-account";
/** The `deleted` view shows this long before the sign-out (§5.2). */
export const DELETED_HOLD_MS = 2_000;
/** Where the browser lands after the deletion (P11's home renders the "Account deleted" notice from it). */
export const DELETED_LANDING = "/?account=deleted";
/** sessionStorage key: the masked address the landing notice names (never the address itself). */
export const DELETED_EMAIL_STORAGE_KEY = "rc.account.deleted";
/** The username availability check waits this long after the last keystroke (§4.12). */
export const USERNAME_DEBOUNCE_MS = 300;
/** Resend the email code after (§4.12). */
export const EMAIL_RESEND_SEC = 45;

/** The export status poll while the socket is down and the tab visible (the TanStack refetchInterval schedule). */
export const EXPORT_FALLBACK: FallbackSchedule = {
  delayMs: EXPORT_POLL.first,
  stepsMs: [...Array<number>(EXPORT_POLL.firstCount).fill(EXPORT_POLL.first), EXPORT_POLL.then],
  stopAfterMs: EXPORT_POLL.stopAfter,
};

// ── Export row ───────────────────────────────────────────────────────────────────────────────────────────────────
export type ExportPhase = "idle" | "busy" | "ready" | "cooldown";
export interface ExportRowView {
  phase: ExportPhase;
  /** The button (or link) label. */
  label: string;
  note: string;
  disabled: boolean;
  /** Ready: the download link replaces the request button. */
  download: boolean;
}

export function exportInFlight(dto: Pick<ExportStatusDTO, "status"> | null | undefined): boolean {
  return dto?.status === "queued" || dto?.status === "running";
}

/**
 * The Download your data row. `limitedUntil` is a 429's next-allowed instant (it wins over the row's own, which the
 * server computes the same way). A ready archive past its expiry reads `expired` (the server already maps it).
 */
export function exportRowView(dto: ExportStatusDTO | null | undefined, now: Date, fmt: DateFmt, limitedUntil?: string | null): ExportRowView {
  const status = dto?.status ?? "none";
  if (status === "queued" || status === "running") {
    return { phase: "busy", label: C.preparing, note: C.preparingNote, disabled: true, download: false };
  }
  if (status === "ready") {
    return { phase: "ready", label: C.downloadCta, note: C.readyNote(shortDate(dto?.expiresAt, fmt)), disabled: false, download: true };
  }
  const next = [limitedUntil ?? null, dto?.nextAllowedAt ?? null]
    .filter((v): v is string => !!v && new Date(v).getTime() > now.getTime())
    .sort()
    .pop();
  const lead = status === "failed" ? `${C.failedNote} ` : status === "expired" ? `${C.expiredNote} ` : "";
  if (next) {
    return { phase: "cooldown", label: C.requestExport, note: `${lead}${C.nextAllowed(shortDate(next, fmt))}`, disabled: true, download: false };
  }
  return { phase: "idle", label: C.requestExport, note: lead ? `${lead}${C.downloadNote}` : C.downloadNote, disabled: false, download: false };
}

/** The next-allowed instant a 429 `export_daily_limit` names (details first, then Retry-After from `now`). */
export function nextAllowedFromError(details: Record<string, unknown> | undefined, retryAfterSec: number | undefined, now: Date): string | null {
  const v = details?.nextAllowedAt;
  if (typeof v === "string" && !Number.isNaN(new Date(v).getTime())) return v;
  if (typeof retryAfterSec === "number" && retryAfterSec > 0) return new Date(now.getTime() + retryAfterSec * 1000).toISOString();
  return null;
}

/** The status a queued request shows at once (the POST answers it too; this is the optimistic fallback). */
export function queuedStatus(prev: ExportStatusDTO | null | undefined, now: Date): ExportStatusDTO {
  return { ref: prev?.ref ?? null, status: "queued", requestedAt: now.toISOString(), readyAt: null, expiresAt: null, nextAllowedAt: null };
}

/** `export:ready {jobRef, expiresAt}` applied to the cached status (a frame for another export is ignored). */
export function readyStatus(prev: ExportStatusDTO | null | undefined, frame: { jobRef: string; expiresAt: string }, now: Date): ExportStatusDTO | null {
  if (prev && prev.ref && prev.ref !== frame.jobRef) return null;
  return {
    ref: frame.jobRef,
    status: "ready",
    requestedAt: prev?.requestedAt ?? null,
    readyAt: now.toISOString(),
    expiresAt: frame.expiresAt,
    nextAllowedAt: prev?.nextAllowedAt ?? null,
  };
}

// ── Username field ───────────────────────────────────────────────────────────────────────────────────────────────
export type UsernameTone = "neutral" | "good" | "bad";
export interface UsernameHint {
  tone: UsernameTone;
  text: string;
  /** The value may be saved now. */
  canSave: boolean;
  /** The availability query should run for this value. */
  check: boolean;
}

/**
 * What the field says under the input. `typed` is the raw input; `current` the member's username; `answer` the
 * availability answer for exactly this value (undefined while it loads).
 */
export function usernameHint(typed: string, current: string | null, answer: UsernameAvailability | undefined, fmt: DateFmt): UsernameHint {
  const u = normaliseUsernameInput(typed);
  if (!u) return { tone: "neutral", text: C.usernameInvalid, canSave: false, check: false };
  if (checkUsernameFormat(u)) return { tone: "bad", text: C.usernameInvalid, canSave: false, check: false };
  if (current !== null && u === current) return { tone: "neutral", text: C.usernameSameAsNow, canSave: false, check: false };
  if (!answer) return { tone: "neutral", text: C.usernameChecking, canSave: false, check: true };
  if (answer.available) return { tone: "good", text: C.usernameAvailable, canSave: true, check: true };
  switch (answer.reason) {
    case "taken":
      return { tone: "bad", text: answer.suggestion ? C.usernameTakenTry(answer.suggestion) : C.usernameTaken, canSave: false, check: true };
    case "reserved":
      return { tone: "bad", text: C.usernameReserved, canSave: false, check: true };
    case "cooldown":
      return { tone: "bad", text: C.usernameCooldown(shortDate(answer.nextChangeAt, fmt)), canSave: false, check: true };
    default:
      return { tone: "bad", text: C.usernameInvalid, canSave: false, check: true };
  }
}

/** A case-only change (`Owl` → `owl`) keeps the key: the server still allows it (same holder). */
export function sameKey(a: string, b: string | null): boolean {
  return b !== null && usernameKeyOf(normaliseUsernameInput(a)) === usernameKeyOf(b);
}

/** The cooldown end the member's own row implies (`usernameChangeableAt` of MyProfile), when it is in the future. */
export function cooldownUntil(changeableAt: string | null | undefined, now: Date): string | null {
  if (!changeableAt) return null;
  return new Date(changeableAt).getTime() > now.getTime() ? changeableAt : null;
}

// ── Delete account modal ─────────────────────────────────────────────────────────────────────────────────────────
export type DeleteState = "loading" | "load_error" | "default" | "active_sub" | "typed" | "deleting" | "error" | "deleted";

export type ConfirmMatch = "empty" | "mismatch" | "match";

export function confirmMatch(value: string, username: string | null | undefined): ConfirmMatch {
  if (!value) return "empty";
  return username && value === username ? "match" : "mismatch";
}

export function confirmHint(m: ConfirmMatch): string {
  return m === "match" ? D.hintMatch : m === "mismatch" ? D.hintMismatch : D.hintEmpty;
}

/** The blockers the modal lists (known ones, in order; an unknown server reason is dropped). */
export function knownBlockers(list: readonly string[] | null | undefined): DeleteBlocker[] {
  const set = new Set(list ?? []);
  return DELETE_BLOCKERS.filter((b) => set.has(b));
}

/**
 * The modal's board state (§4.13): `deleted` and `deleting` win; then a failed submit (`error`); then the loaded
 * preview: a typed match is `typed`, an active membership `active_sub`, else `default` (blockers are a variant of
 * `default`/`active_sub`, shown as a banner with Delete disabled).
 */
export function deleteState(input: {
  preview: DeletionPreview | null | undefined;
  previewError: boolean;
  match: ConfirmMatch;
  submitting: boolean;
  failed: boolean;
  deleted: boolean;
}): DeleteState {
  if (input.deleted) return "deleted";
  if (input.submitting) return "deleting";
  if (input.failed) return "error";
  if (!input.preview) return input.previewError ? "load_error" : "loading";
  if (input.match === "match" && knownBlockers(input.preview.blockers).length === 0) return "typed";
  return input.preview.membership.active ? "active_sub" : "default";
}

/** Delete is enabled only for an exact match with no blocker, and never while it runs. */
export function canDelete(state: DeleteState, preview: DeletionPreview | null | undefined, match: ConfirmMatch): boolean {
  if (!preview || state === "deleting" || state === "deleted" || state === "loading" || state === "load_error") return false;
  return match === "match" && knownBlockers(preview.blockers).length === 0;
}

/**
 * Clerk's step-up hint (`@clerk/shared` `reverificationError()`): `useReverification` opens Clerk's verification
 * dialog when the fetcher RETURNS this shape, then calls the fetcher again. Our server answers 403
 * `reverification_required` (envelope), so the fetcher maps that error to the hint.
 */
export const REVERIFICATION_HINT = {
  clerk_error: { type: "forbidden", reason: "reverification-error", metadata: { reverification: { level: "second_factor", afterMinutes: 10 } } },
} as const;

export function isReverificationRequired(err: unknown): boolean {
  return !!err && typeof err === "object" && (err as { code?: unknown }).code === "reverification_required";
}

/** A Clerk ClerkAPIResponseError's first error code (`form_identifier_exists`, `form_code_incorrect`, …), or null. */
export function clerkErrorCode(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const errors = (err as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || errors.length === 0) return null;
  const code = (errors[0] as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

/** "r••••@gmail.com" (the plan's mask: first character of the local part, then the domain). */
export function maskAddress(email: string | null | undefined): string {
  if (!email) return "";
  const at = email.lastIndexOf("@");
  if (at <= 0) return "••••";
  return `${Array.from(email.slice(0, at))[0]}••••${email.slice(at)}`;
}

/** A loose email check before Clerk sees it (Clerk is the real judge). */
export function looksLikeEmail(v: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
}

/** The Password row's line (verify-1 UI 6): set; not set with Google; not set with email codes only; loading. */
export function passwordDescription(facts: { passwordEnabled: boolean; googleMasked: string | null } | null): string {
  if (!facts) return C.loadingClerk;
  if (facts.passwordEnabled) return C.passwordSet;
  return facts.googleMasked ? C.passwordNotSet : C.passwordNotSetEmailCode;
}
