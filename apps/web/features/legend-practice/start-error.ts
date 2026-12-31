// P8 (phase-08 S14): the first line of the legend start's error state.

import { ApiError } from "@/lib/api/errors";

/**
 * A request the client gave up on (the api client's timeout) never reached an answer, so it has no request id and the
 * game may still be starting: say so; Try Again resumes it with the same idempotency key (FIX-2, round-2 R2-6).
 */
export function startErrorLine(err: unknown): string {
  return err instanceof ApiError && err.code === "timeout" ? "Starting is taking longer than usual." : "The game didn't start.";
}
