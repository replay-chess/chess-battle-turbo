// The launch reconcile's gate (phase-13 plan §6.5 step 14, §8.3 steps 9 and 16; security review H1). Pure, no
// imports: reconcile-billing.ts (its exit code and the refused `--apply`), the backfill registry's verification
// (lib/backfill-steps.ts `reconcile-billing`) and the local rehearsal's step 16 check all judge the same counts here.
//
// A failed read is a stored subscription the provider could not account for: a read error, or a subscription it does
// not hold while the row still grants access (a row of a retired provider: nothing here can renew, cancel or revoke
// it, while that provider might still charge). Either way the launch stops: `failedReads` must be 0, with no owner
// override. Then 0 differences (after `--apply` and its re-read).

export interface ReconcileCounts {
  differences: number;
  failedReads: number;
}

const count = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

/** ok only with 0 failed reads and 0 differences; a missing or malformed count never passes. */
export function reconcileGate(c: Partial<ReconcileCounts> | null | undefined): { ok: boolean; reason: string | null } {
  const failedReads = count(c?.failedReads);
  const differences = count(c?.differences);
  if (failedReads === null || differences === null) return { ok: false, reason: "no reconcile counts (failedReads and differences are required)" };
  if (failedReads > 0) {
    return {
      ok: false,
      reason: `${failedReads} failed read(s): a stored subscription the provider cannot account for; the launch stops here until every one is explained and fixed (no override)`,
    };
  }
  if (differences > 0) return { ok: false, reason: `${differences} stored subscription(s) still differ from the provider` };
  return { ok: true, reason: null };
}
