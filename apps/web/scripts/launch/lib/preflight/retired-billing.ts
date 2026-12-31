// P6 · No entitled member left on a retired billing provider (security review H1; the billing provider move has no
// dual-provider path, DESIGN.md). A member still entitled through the previous provider would keep access with
// nothing to renew, cancel or revoke it here, while that provider might keep charging them. The owner confirmed there
// are none; this part proves it on the data before the launch.
//
// The count runs on OLD_DIRECT_URL (the database the window copies; the new one is empty before the window, and the
// launch reconcile's failedReads = 0 gate covers it after the copy), read-only, behind preflight's database guard. It
// counts users that are entitled by the shared predicate (@repo/db/billing/entitled-sql, the web's isEntitled as SQL)
// AND hold a retired-provider reference (a subscription id, or the retired customer column) AND have no billing
// customer of the current provider (`billingCustomerId`; absent on the old schema, so every row there lacks one).
// Only the count is printed, never a row.
//
// Above 0 the part fails, unless the owner acknowledges the exact count: `preflight.ts --ack-retired-billing=<n>`. The
// acknowledgement names the count, so a changed count fails again.
import { entitledSqlText } from "@repo/db/billing/entitled-sql";
import { livePart, type PreflightContext } from "./context";
import { fail, pass, type Part } from "./types";

export const ACK_RETIRED_BILLING_FLAG = "--ack-retired-billing";
const NAME = "retired billing";
const REQUIRED = ["subscriptionId", "subscriptionStatus", "cancelAtPeriodEnd", "currentPeriodEnd"] as const;

/** The owner's acknowledged count (`--ack-retired-billing=<n>`, the last one wins), or null. Pure. */
export function ackOf(argv: readonly string[]): number | null {
  let ack: number | null = null;
  for (const a of argv) {
    if (!a.startsWith(`${ACK_RETIRED_BILLING_FLAG}=`)) continue;
    const v = a.slice(ACK_RETIRED_BILLING_FLAG.length + 1);
    ack = /^\d{1,9}$/.test(v) ? Number(v) : null;
  }
  return ack;
}

/**
 * The retired provider's customer column of `users`: the one `<name>CustomerId` column that is not the current
 * `billingCustomerId` (the schema keeps it under its old name until a contraction migration; found by shape so this
 * file never names a provider). Pure.
 */
export function retiredCustomerColumn(columns: ReadonlySet<string>): string | null {
  return [...columns].filter((c) => /^[a-z][A-Za-z]*CustomerId$/.test(c) && c !== "billingCustomerId").sort()[0] ?? null;
}

/** The count statement for this schema (tagged output line `retired|<n>`), or why it cannot be judged. Pure. */
export function retiredBillingSql(columns: ReadonlySet<string>): string | { error: string } {
  const missing = REQUIRED.filter((c) => !columns.has(c));
  if (missing.length) return { error: `users lacks ${missing.join(", ")}` };
  // The shared predicate reads the pause window; the old schema has none (nobody is paused there).
  const pause = ["pausedFrom", "pausedUntil"].filter((c) => !columns.has(c)).map((c) => `, NULL::timestamp(3) AS "${c}"`).join("");
  const retired = retiredCustomerColumn(columns);
  const refs = [`u."subscriptionId" IS NOT NULL`, ...(retired ? [`u."${retired}" IS NOT NULL`] : [])].join(" OR ");
  const noCurrentCustomer = columns.has("billingCustomerId") ? ` AND u."billingCustomerId" IS NULL` : "";
  return (
    `SELECT 'retired|' || count(*) FROM (SELECT u.*${pause} FROM users u) u\n` +
    `WHERE ${entitledSqlText("u")} AND (${refs})${noCurrentCustomer};`
  );
}

/** The count against the owner's acknowledgement. Pure. */
export function judgeRetiredBilling(count: number, ack: number | null): Part {
  const what = "entitled member(s) hold a retired provider's subscription or customer reference and no current billing customer";
  if (count === 0) return pass(NAME, `0 ${what}${ack !== null && ack > 0 ? ` (the acknowledgement of ${ack} is no longer needed)` : ""}`);
  if (ack === count) return pass(NAME, `${count} ${what}: acknowledged by the owner (${ACK_RETIRED_BILLING_FLAG}=${count})`);
  if (ack !== null) return fail(NAME, `acknowledged ${ack} but the count is now ${count}: re-check, then ${ACK_RETIRED_BILLING_FLAG}=${count}`);
  return fail(
    NAME,
    `${count} ${what}: they keep access with nothing here to renew or end it, while the old provider may still charge them. ` +
      `Cancel each at the old provider and end the rows, or acknowledge the exact count with ${ACK_RETIRED_BILLING_FLAG}=${count}`,
  );
}

/** The part: the old database's users columns, then the count. */
export async function retiredBillingParts(ctx: PreflightContext): Promise<Part[]> {
  return livePart(NAME, async () => {
    const cols = ctx.sql("OLD_DIRECT_URL", `SELECT 'col|' || column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users';`);
    if (cols.status !== 0) return fail(NAME, `psql exit ${cols.status}: ${cols.stderr.trim().split("\n")[0] ?? ""}`);
    const columns = new Set(cols.stdout.split("\n").filter((l) => l.startsWith("col|")).map((l) => l.slice(4).trim()));
    if (columns.size === 0) return fail(NAME, "no users table on the old database");
    const sql = retiredBillingSql(columns);
    if (typeof sql !== "string") return fail(NAME, `cannot judge: ${sql.error}`);
    const r = ctx.sql("OLD_DIRECT_URL", sql);
    const line = r.stdout.split("\n").find((l) => l.startsWith("retired|"));
    if (r.status !== 0 || !line) return fail(NAME, `psql exit ${r.status}: ${r.stderr.trim().split("\n")[0] ?? "no count"}`);
    return judgeRetiredBilling(Number(line.slice("retired|".length)), ackOf(ctx.argv));
  });
}
