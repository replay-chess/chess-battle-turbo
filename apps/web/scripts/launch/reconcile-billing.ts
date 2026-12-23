/**
 * B-L2 · every stored subscription against the payment provider (phase-13 plan §6.5 step 14, §8.3 step 16;
 * interface check N22, R3; P13-D2; billing provider move: DESIGN.md).
 *
 * For every user with a `subscriptionId` (all statuses) the provider's view is read through the web app's
 * provider-neutral billing registry (`billingProvider()`, via lib/billing-reconcile.ts, ≤ 5 reads a second) and compared
 * with the stored `subscriptionStatus`, `currentPeriodEnd` and `cancelAtPeriodEnd`. Differences are listed (user
 * referenceIds on the console, counts in the summary) and, with `--apply`, written through
 * `applySubscriptionSnapshot(snapshot, { source: "reconcile" })`, the same compare-and-set the webhook and the daily
 * `membership-reconcile` task use (no new write path). One `audit_logs` row per applied run.
 *
 * A subscription the provider does not hold (404) is `ended` when the stored row grants nothing any more (an ended
 * status and no access left: e.g. a row of the old site's previous provider, which has no customers to migrate), and a
 * failed read otherwise (a row that still claims access).
 *
 * Gate (security review H1; lib/reconcile-gate.ts): failedReads must be 0, with no owner override. A failed read
 * fails the run (exit 1, dry run included), `--apply` then writes nothing, and the backfill step and the launch stop:
 * a row still entitled through a retired provider would keep access with nothing here to end it while that provider
 * might keep charging. Fix the row (cancel at the old provider, end the row) and re-run.
 *
 *   pnpm --filter web exec tsx scripts/launch/reconcile-billing.ts            # dry run: the differences
 *   pnpm --filter web exec tsx scripts/launch/reconcile-billing.ts --apply    # writes them, then re-reads to verify
 *   options: --target-env NAME (default PROD_DIRECT_URL), --i-am-in-the-window (stage B: Neon target and live provider
 *            reads, with APP_ENV=production and the provider's production env), --json (one summary line)
 *
 * Verification (plan §6.5 step 14): after `--apply` a second compare finds 0 differences and 0 failed reads. Applied rows do not run the entitlement fan-out (no Clerk call from here): their claims follow
 * at the next claims sync (re-run step 13 for the listed users, or the member's next sign-in). Exit 0 ok, 1 differences
 * left or reads failed, 2 usage/guard/config.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeAudit } from "@repo/db/audit";
import { BillingProviderError, type SubscriptionSnapshot } from "../../lib/billing/providers/types";
import { LaunchGuardError } from "./lib/guard";
import { openDb, redactUrls, resolveTarget, rows } from "./lib/db-target";
// Also registers the `server-only` resolve hook (lib/billing/entitlement.ts and the provider registry start with it).
import { openReconcileProvider, ProviderConfigError, type ReconcileProvider } from "./lib/billing-reconcile";
import { reconcileGate } from "./lib/reconcile-gate";

type Env = Record<string, string | undefined>;
type Db = ReturnType<typeof openDb>;

export const COMPARED_FIELDS = ["subscriptionStatus", "currentPeriodEnd", "cancelAtPeriodEnd"] as const;

/** Stored statuses that grant nothing by themselves (an ended subscription; access only while a period is left). */
export const ENDED_STATUSES: readonly string[] = ["cancelled", "expired", "failed", "paused"];

export interface StoredSubscription {
  id: bigint;
  referenceId: string;
  subscriptionId: string;
  subscriptionStatus: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  subscriptionProductId: string | null;
}

export const STORED_SQL = `SELECT id, "referenceId", "subscriptionId", "subscriptionStatus",
       ("currentPeriodEnd" AT TIME ZONE 'UTC') AS "currentPeriodEnd", "cancelAtPeriodEnd", "subscriptionProductId"
  FROM users WHERE "subscriptionId" IS NOT NULL ORDER BY id`;

function ms(d: string | Date | null | undefined): number | null {
  if (d === null || d === undefined) return null;
  const t = (d instanceof Date ? d : new Date(d)).getTime();
  return Number.isNaN(t) ? null : t;
}

/** Pure: the compared fields that differ between the stored row and the provider's snapshot (period end to the second). */
export function differingFields(stored: StoredSubscription, snap: Pick<SubscriptionSnapshot, "status" | "currentPeriodEnd" | "cancelAtPeriodEnd">): string[] {
  const out: string[] = [];
  if ((stored.subscriptionStatus ?? null) !== (snap.status ?? null)) out.push("subscriptionStatus");
  const a = ms(stored.currentPeriodEnd);
  const b = ms(snap.currentPeriodEnd);
  if (a === null || b === null ? a !== b : Math.abs(a - b) >= 1000) out.push("currentPeriodEnd");
  if (Boolean(stored.cancelAtPeriodEnd) !== Boolean(snap.cancelAtPeriodEnd)) out.push("cancelAtPeriodEnd");
  return out;
}

/** Pure: the stored row grants nothing any more (an ended status, no period left). */
export function storedHasEnded(stored: StoredSubscription, now: Date = new Date()): boolean {
  if (!ENDED_STATUSES.includes(stored.subscriptionStatus ?? "")) return false;
  const end = ms(stored.currentPeriodEnd);
  return end === null || end <= now.getTime();
}

export interface CompareResult {
  checked: number;
  /** Not held by the provider and already ended here (nothing to reconcile). */
  ended: number;
  failedReads: number;
  differences: { userId: bigint; ref: string; fields: string[]; snapshot: SubscriptionSnapshot }[];
  fields: Record<string, number>;
}

export async function compareAll(
  db: Db,
  provider: ReconcileProvider,
  opts: { sleep?: (ms: number) => Promise<void>; onError?: (ref: string, err: unknown) => void; now?: Date } = {},
): Promise<CompareResult> {
  const sleep = opts.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t)));
  const stored = await rows<StoredSubscription>(db, STORED_SQL);
  const out: CompareResult = { checked: 0, ended: 0, failedReads: 0, differences: [], fields: {} };
  for (const s of stored) {
    const t0 = Date.now();
    try {
      const snap = await provider.retrieve(s.subscriptionId);
      out.checked++;
      const fields = differingFields(s, snap);
      if (fields.length > 0) {
        out.differences.push({ userId: s.id, ref: s.referenceId, fields, snapshot: snap });
        for (const f of fields) out.fields[f] = (out.fields[f] ?? 0) + 1;
      }
    } catch (err) {
      if (err instanceof BillingProviderError && err.kind === "not_found" && storedHasEnded(s, opts.now)) out.ended++;
      else {
        out.failedReads++;
        opts.onError?.(s.referenceId, err);
      }
    }
    const wait = provider.spacingMs - (Date.now() - t0);
    if (wait > 0) await sleep(wait);
  }
  return out;
}

/** Applies each difference through the billing seam's compare-and-set. Returns how many rows the CAS wrote. */
export async function applyDifferences(db: Db, diffs: CompareResult["differences"], log: (s: string) => void): Promise<{ changed: number; outcomes: Record<string, number> }> {
  const [{ applySubscriptionSnapshot, createPrismaSnapshotStore }, { providerTimeOf }] = await Promise.all([
    import("../../lib/billing/entitlement"),
    import("../../lib/billing/entitlement-rules"),
  ]);
  const store = createPrismaSnapshotStore(db as never);
  const outcomes: Record<string, number> = {};
  let changed = 0;
  for (const d of diffs) {
    const r = await applySubscriptionSnapshot(
      d.snapshot,
      { source: "reconcile", userId: d.userId, eventTime: providerTimeOf(d.snapshot) },
      { store, log: (level, message) => log(`  [${level}] ${message}`) },
    );
    outcomes[r.status] = (outcomes[r.status] ?? 0) + 1;
    if (r.changed) changed++;
  }
  return { changed, outcomes };
}

export async function main(argv: readonly string[], env: Env = process.env, log: (s: string) => void = (s) => console.log(s)): Promise<number> {
  let apply = false;
  let json = false;
  let envName: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--apply") apply = true;
    else if (a === "--json") json = true;
    else if (a === "--dry-run" || a === "--i-am-in-the-window") continue;
    else if (a === "--target-env") envName = argv[++i];
    else {
      log(`reconcile-billing: unknown argument ${a}`);
      return 2;
    }
  }
  const target = resolveTarget("new", { env, argv, envName });
  let provider: ReconcileProvider;
  try {
    provider = await openReconcileProvider(env, argv);
  } catch (e) {
    log(`reconcile-billing: ${(e as Error).message}`);
    return 2;
  }
  const say = json ? () => undefined : log;
  say(`target   ${target.label} (${target.guard.kind})`);
  say(`provider ${provider.id} (${provider.mode}; ${provider.host}); one read every ${provider.spacingMs} ms`);
  say(`mode     ${apply ? "APPLY" : "dry run (pass --apply to write)"}`);
  const db = openDb(target);
  try {
    const onError = (ref: string, err: unknown) =>
      say(`  read failed: user ${ref} (${err instanceof BillingProviderError ? (err.kind === "not_found" ? "not held by the provider, and the row still claims access" : err.kind) : err instanceof Error ? err.name : "error"})`);
    const before = await compareAll(db, provider, { onError });
    say(`checked  ${before.checked} subscription(s); ${before.ended} ended and gone at the provider; failed reads ${before.failedReads}; differences ${before.differences.length}`);
    for (const d of before.differences) say(`  difference: user ${d.ref} (${d.fields.join(", ")})`);
    let after = before;
    let applied = { changed: 0, outcomes: {} as Record<string, number> };
    if (apply && before.failedReads > 0) say(`refused  --apply writes nothing while a read failed: ${reconcileGate({ differences: before.differences.length, failedReads: before.failedReads }).reason}`);
    else if (apply && before.differences.length > 0) {
      applied = await applyDifferences(db, before.differences, say);
      say(`applied  ${applied.changed} row(s) changed (${Object.entries(applied.outcomes).map(([k, v]) => `${k} ${v}`).join(", ")})`);
      await writeAudit(db, { category: "BILLING", action: "backfill.reconcile_billing", actorKind: "SYSTEM", targetType: "backfill", targetId: "reconcile_billing", meta: { checked: before.checked, differences: before.differences.length, changed: applied.changed, failedReads: before.failedReads } }, { strict: true });
      after = await compareAll(db, provider, { onError });
      say(`verify   ${reconcileGate({ differences: after.differences.length, failedReads: after.failedReads }).ok ? "ok" : "FAILED"}: ${after.differences.length} difference(s) left, ${after.failedReads} failed read(s)`);
    }
    if (json) log(JSON.stringify({ checked: before.checked, ended: before.ended, differences: before.differences.length, fields: before.fields, changed: applied.changed, left: after.differences.length, failedReads: after.failedReads }));
    // The gate: any failed read fails the run (dry run too); after --apply, any difference left too.
    if (after.failedReads > 0) {
      say(`GATE     ${reconcileGate({ differences: after.differences.length, failedReads: after.failedReads }).reason}`);
      return 1;
    }
    return apply && after.differences.length > 0 ? 1 : 0;
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`reconcile-billing failed: ${redactUrls(err instanceof Error ? `${err.name}: ${err.message}` : String(err))}`);
      process.exit(err instanceof LaunchGuardError || err instanceof ProviderConfigError ? 2 : 1);
    },
  );
}
