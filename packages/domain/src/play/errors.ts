// The errors the challenge use cases answer (phase-09 plan §5.6, §7.1 CHL-1…5, §8.9). The domain cannot import the
// web's ApiError (apps/web depends on @repo/domain, not the reverse), so each refusal is a ChallengeError carrying the
// contract's error code (`@repo/contracts/http/codes`), its `details` and an optional Retry-After; the route maps it
// 1:1 onto ApiError. Every `details.reason` is registered in CONFLICT_REASONS, GONE_REASONS or RATE_LIMIT_REASONS
// (codes.test.ts and the contract tests assert it).
import type { ErrorCode } from "@repo/contracts/http/codes";

export type ChallengeErrorInit = {
  details?: Record<string, unknown>;
  retryAfterSec?: number;
};

export class ChallengeError extends Error {
  readonly code: ErrorCode;
  readonly details?: Record<string, unknown>;
  readonly retryAfterSec?: number;

  constructor(code: ErrorCode, init: ChallengeErrorInit = {}) {
    super(`challenge: ${code}${init.details?.reason ? ` (${String(init.details.reason)})` : ""}`);
    this.name = "ChallengeError";
    this.code = code;
    if (init.details) this.details = init.details;
    if (init.retryAfterSec !== undefined) this.retryAfterSec = init.retryAfterSec;
  }
}

export function isChallengeError(value: unknown): value is ChallengeError {
  return value instanceof ChallengeError;
}

/** 404: unknown code, unknown practice position or share. */
export const notFound = (what: "challenge" | "position" | "share" = "challenge") => new ChallengeError("not_found", { details: { what } });
/** 409 `conflict` with a registered reason (and the game a member can open, when there is one). */
export const conflict = (reason: "already_started" | "own_link" | "already_in_game", gameRef?: string | null) =>
  new ChallengeError("conflict", { details: gameRef ? { reason, gameRef } : { reason } });
/** 410 `gone` with a registered reason. */
export const gone = (reason: "expired" | "cancelled" | "declined" | "creator_unavailable") => new ChallengeError("gone", { details: { reason } });
