// The member save of a finished line drill (phase-08 plan §4 S11 P8b states, §5.3 S11, D8-10): pure parts, shared by
// the hook (useDrillSave.ts) and the lazy runtime (drill-outbox.ts). No React, no network, no storage here.
//
//   saving            "Line complete." + the button spinner while LRN-3 runs (≤ 1 s)     data-state complete_saving
//   complete_member   "Line complete. In your review queue · {dueLabel}."                  data-state complete_member
//   save_failed       "Line complete. We couldn't save it to your queue." + Retry           data-state complete_save_failed
//   queued            offline: the run waits in the outbox, "Saved on this device"          data-state complete_save_failed
//   local             LRN-3 answered 404 (`learn-v3` off for this member): P8a's local view  data-state complete_local
//   denied            a 402 for a member whose claim is stale: the trial CTA inline         data-state complete_none
//
// The member copy is TRN's `reviewQueueLine` (opening/due-label.ts, a server subpath); it is repeated here so the
// browser never loads a server module: drill-save-core.test.ts pins the two to the same text.

/** "Line complete. In your review queue · Fri 08:00." (S11 `complete_member`). */
export function memberSavedLine(dueLabel: string): string {
  return `Line complete. In your review queue · ${dueLabel}.`;
}

export type DrillSaveState =
  | { kind: "saving" }
  | { kind: "complete_member"; dueLabel: string }
  | { kind: "save_failed" }
  | { kind: "queued" }
  | { kind: "local" }
  | { kind: "denied"; reason: "paywall" | "unauthorized" };

/** LRN-3's body (`DrillCompleteBody`), built on the device at completion. */
export type DrillSaveBody = { clientAttemptId: string; mistakes: number; hintsUsed: number; timeMs: number; reviewedAt: string };

/** One queued drill (outbox kind `openingDrills`, entry id = `clientAttemptId`). */
export type DrillOutboxItem = { slug: string; body: DrillSaveBody };

/** The outbox kind of the member drill save. */
export const DRILL_OUTBOX_KIND = "openingDrills" as const;

/** The body of one finished run (the counts clamped to the contract's bounds). */
export function drillSaveBody(result: { mistakes: number; hintsUsed: number; timeMs: number }, clientAttemptId: string, now: Date): DrillSaveBody {
  const int = (v: number, max: number) => Math.min(max, Math.max(0, Math.round(Number.isFinite(v) ? v : 0)));
  return {
    clientAttemptId,
    mistakes: int(result.mistakes, 50),
    hintsUsed: int(result.hintsUsed, 20),
    timeMs: int(result.timeMs, 3_600_000),
    reviewedAt: now.toISOString(),
  };
}

/** What a failed LRN-3 call means for the save. */
export type DrillFailure = "offline" | "retry" | "paywall" | "unauthorized" | "off" | "drop";

/**
 * An error of `api()` (or anything thrown) → what to do: `offline` / `retry` keep the run (queue it), `paywall` (402)
 * and `unauthorized` (401) stop with the inline CTA, `off` (404: the flag is off or the opening is gone) shows the local
 * completion, `drop` (409 drill_not_available, 400) gives up on that run.
 */
export function classifyDrillFailure(err: unknown): DrillFailure {
  const e = err as { status?: unknown; code?: unknown } | null;
  const status = typeof e?.status === "number" ? e.status : 0;
  const code = typeof e?.code === "string" ? e.code : "";
  if (code === "offline" || code === "network" || code === "timeout" || code === "aborted") return code === "offline" || code === "network" ? "offline" : "retry";
  if (status === 402 || code === "subscription_required") return "paywall";
  if (status === 401 || code === "unauthorized") return "unauthorized";
  if (status === 404 || code === "not_found") return "off";
  if (status === 409 || status === 400 || status === 413 || code === "conflict" || code === "validation_failed") return "drop";
  return "retry";
}

/** The state a failure leads to. */
export function stateAfterFailure(f: DrillFailure, queued: boolean): DrillSaveState {
  switch (f) {
    case "offline":
    case "retry":
      return queued ? { kind: "queued" } : { kind: "save_failed" };
    case "paywall":
    case "unauthorized":
      return { kind: "denied", reason: f };
    case "off":
      return { kind: "local" };
    case "drop":
      return { kind: "save_failed" };
  }
}

/** The drill root's `data-state` for a save state (the board names in plan §4 S11). */
export function saveStateName(s: DrillSaveState): string {
  switch (s.kind) {
    case "saving":
      return "complete_saving";
    case "complete_member":
      return "complete_member";
    case "save_failed":
    case "queued":
      return "complete_save_failed";
    case "local":
      return "complete_local";
    case "denied":
      return "complete_none";
  }
}

/** The completion line of a save state. */
export function saveLine(s: DrillSaveState): string {
  switch (s.kind) {
    case "complete_member":
      return memberSavedLine(s.dueLabel);
    case "save_failed":
      return "Line complete. We couldn't save it to your queue.";
    case "queued":
      return "Line complete. Saved on this device. It goes to your review queue when you're back online.";
    case "denied":
      return "Line complete. Start your free trial to get this line back tomorrow.";
    case "saving":
    case "local":
      return "Line complete.";
  }
}

/**
 * A member ref whose `openingDrills` queue the localStorage hint marks as non-empty (`rc.outbox.<ref>.openingDrills`),
 * from the storage keys. Lets a public page flush a queue left by an earlier visit without asking who is signed in.
 */
export function hintedDrillRefs(keys: readonly string[], valueOf: (key: string) => string | null): string[] {
  const out: string[] = [];
  for (const k of keys) {
    const m = /^rc\.outbox\.([^.]+)\.openingDrills$/.exec(k);
    if (m && Number(valueOf(k) ?? "0") > 0) out.push(m[1]!);
  }
  return out;
}
