// The errors the share use cases raise (phase-09 plan §7.1 SP-1…3, §5.6). Each carries a code of the contracts' error
// ledger (@repo/contracts/http/codes) and the details the route sends; the web's route wraps it into its ApiError
// (WEB/lib/data/shares.ts), so this package never imports the web.
import type { ErrorCode } from "@repo/contracts/http/codes";

export type ShareErrorInit = {
  message?: string;
  details?: Record<string, unknown>;
  fields?: Record<string, string>;
  retryAfterSec?: number;
};

export class ShareError extends Error {
  readonly code: ErrorCode;
  readonly details?: Record<string, unknown>;
  readonly fields?: Record<string, string>;
  readonly retryAfterSec?: number;

  constructor(code: ErrorCode, init: ShareErrorInit = {}) {
    super(init.message ?? code);
    this.name = "ShareError";
    this.code = code;
    if (init.details) this.details = init.details;
    if (init.fields) this.fields = init.fields;
    if (init.retryAfterSec !== undefined) this.retryAfterSec = init.retryAfterSec;
  }
}

export function isShareError(err: unknown): err is ShareError {
  return err instanceof ShareError;
}
