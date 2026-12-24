// HTTP contract of content reports (phase-05 plan §7.1 W7 `POST /api/reports`, api SYS-6; §0 "Content reports").
// One `reports` table and one handler: P5 writes `mistake` and `puzzle` targets; P10 adds `user` and `game` as
// discriminated branches of the same body (consistency R-02 / 5.5), later phases `coach_answer`, `lesson`, `position`.
// The registry entry lives in registry/reports.ts.
import { z } from "zod";
import { FenLoose, Ref } from "./common";
import { ShareCode } from "./share";

/** P5's targets. The DB enum `ReportTarget` already holds P10's values, so P10 needs no `ADD VALUE`. */
export const REPORT_TARGETS = ["mistake", "puzzle"] as const;
export const REPORT_REASONS = ["wrong_solution", "better_move", "illegal_move", "text_wrong", "other"] as const;

export const REPORT_NOTE_MAX = 500;
export const REPORT_MAX_BODY_BYTES = 4_096;

/** `report-burst` 5 / 60 s (P1 burst bucket). */
export const REPORT_BURST_LIMIT = { bucket: "report-burst", limit: 5, windowSec: 60, by: "user" } as const;
/**
 * `report` 20 / 86 400 s: durable, counted in the handler from `reports (reporterId, createdAt)` (api-perf AP-11), so
 * a Neon suspend cannot reset it; answered as 429 `rate_limited` with `details.reason: "report_limit"`.
 */
export const REPORT_DAILY = { limit: 20, windowSec: 86_400 } as const;
/** A second report of the same target by the same viewer inside this window answers 200 `duplicate: true`. */
export const REPORT_DEDUPE_WINDOW_SEC = 86_400;

/**
 * Control characters other than tab, line feed and carriage return (FIX-2): a NUL cannot be stored in a Postgres text
 * column (22021) and none of them belong in a note, so the body is a 400, never a 500.
 */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const noControl = (s: string) => !CONTROL_CHARS.test(s);

/** P5's branch (a Mistake Bank position or a puzzle). Unchanged by P10; `ReportBody` below is the union. */
export const ContentReportBody = z.strictObject({
  targetType: z.enum(REPORT_TARGETS),
  /** A mistake's referenceId, or a Lichess puzzle id. */
  targetRef: z.string().min(1).max(64).refine(noControl, { message: "No control characters" }),
  reason: z.enum(REPORT_REASONS),
  note: z.string().max(REPORT_NOTE_MAX).refine(noControl, { message: "No control characters" }).optional(),
  fen: FenLoose,
});
export type ContentReportBody = z.infer<typeof ContentReportBody>;

// ── P10 (phase-10 plan §7.1 SYS-6, §7.2, D16): player and game reports into the same table and handler ──────────
/** P10's targets (the DB enum `ReportTarget` already has USER and GAME). */
export const PLAYER_REPORT_TARGETS = ["user", "game"] as const;
/** Player report reasons (DB `ReportReason` already has CHEATING, ABUSE, INAPPROPRIATE_NAME, OTHER). */
export const USER_REPORT_REASONS = ["cheating", "abuse", "inappropriate_name", "other"] as const;
export const GAME_REPORT_REASONS = ["cheating", "abuse", "other"] as const;

/** A player (`targetRef` = their userRef). */
export const UserReportBody = z.strictObject({
  targetType: z.literal("user"),
  targetRef: Ref,
  reason: z.enum(USER_REPORT_REASONS),
  note: z.string().max(REPORT_NOTE_MAX).refine(noControl, { message: "No control characters" }).optional(),
});
export type UserReportBody = z.infer<typeof UserReportBody>;

/** A game the viewer played (`targetRef` = gameRef) against `reportedUserRef`. */
export const GameReportBody = z.strictObject({
  targetType: z.literal("game"),
  targetRef: Ref,
  reportedUserRef: Ref,
  reason: z.enum(GAME_REPORT_REASONS),
  note: z.string().max(REPORT_NOTE_MAX).refine(noControl, { message: "No control characters" }).optional(),
});
export type GameReportBody = z.infer<typeof GameReportBody>;

/** Reasons for a coach answer (stored as the DB `ReportReason` ABUSE, TEXT_WRONG and OTHER). */
export const COACH_ANSWER_REPORT_REASONS = ["offensive", "wrong", "other"] as const;

/** One of the viewer's own coach answers (`targetRef` = the coach message's ref; docs/native R16, 12 §8 item 1). */
export const CoachAnswerReportBody = z.strictObject({
  targetType: z.literal("coach_answer"),
  targetRef: Ref,
  reason: z.enum(COACH_ANSWER_REPORT_REASONS),
  note: z.string().max(REPORT_NOTE_MAX).refine(noControl, { message: "No control characters" }).optional(),
});
export type CoachAnswerReportBody = z.infer<typeof CoachAnswerReportBody>;

/** Reasons for a shared position: its note or the name it shows (the DB `ReportReason` in upper case). */
export const SHARED_POSITION_REPORT_REASONS = ["abuse", "inappropriate_name", "other"] as const;

/**
 * A position another player shares at `/s/<code>` (`targetRef` = the share code; docs/native/BACKEND-COMPLIANCE.md C14).
 * The server knows who shared it, also when the page hides the name. Signed out there is no report endpoint: the page
 * and the apps open a mail to the support address instead.
 */
export const SharedPositionReportBody = z.strictObject({
  targetType: z.literal("shared_position"),
  targetRef: ShareCode,
  reason: z.enum(SHARED_POSITION_REPORT_REASONS),
  note: z.string().max(REPORT_NOTE_MAX).refine(noControl, { message: "No control characters" }).optional(),
});
export type SharedPositionReportBody = z.infer<typeof SharedPositionReportBody>;

/**
 * SYS-6 body: a discriminated union on `targetType`. P5's `mistake` / `puzzle` branch is `ContentReportBody`
 * (one schema, two literal values), P10 adds `user` and `game`, the native apps `coach_answer` and `shared_position`.
 */
export const ReportBody = z.discriminatedUnion("targetType", [
  ContentReportBody,
  UserReportBody,
  GameReportBody,
  CoachAnswerReportBody,
  SharedPositionReportBody,
]);
export type ReportBody = z.infer<typeof ReportBody>;
/** True for P5's branch. */
export function isContentReport(body: ReportBody): body is ContentReportBody {
  return body.targetType === "mistake" || body.targetType === "puzzle";
}

/** 201 for a new report; 200 with `duplicate: true` when the viewer reported this target in the last 24 h. */
export const ReportResult = z.object({ ref: Ref, duplicate: z.boolean() });
export type ReportResult = z.infer<typeof ReportResult>;
