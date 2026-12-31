// ADM-13 (phase-12 plan §4.15, §7.3): resolve an open report as dismissed or actioned. One conditional UPDATE on P5's
// columns (`status`, `resolvedAt`, `resolvedById`; there is no resolution-note column, and the audit meta carries only
// the action and the target kind). A report that is no longer open → 409 `conflict {reason: "already_resolved"}`.
import "server-only";
import type { ReportRow, ResolveReportBody } from "@repo/contracts/http/admin";
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";
import { getReportRow, toReportRow } from "@/lib/data/admin/reports";
import type { Tx } from "./positions";

export async function resolveReport(
  tx: Tx,
  ref: string,
  body: ResolveReportBody,
  resolver: { id: bigint },
  now: Date,
): Promise<{ row: ReportRow; targetType: ReportRow["targetType"] }> {
  const status = body.action === "dismiss" ? "DISMISSED" : "ACTIONED";
  const changed = await tx.$executeRaw(Prisma.sql`
    UPDATE reports SET status = ${status}::"ReportStatus", "resolvedAt" = ${now}, "resolvedById" = ${resolver.id}
     WHERE "referenceId" = ${ref} AND status = 'OPEN'::"ReportStatus"`);
  const row = await getReportRow(tx, ref);
  if (!row) throw new ApiError("not_found", { message: "That report does not exist." });
  if (changed === 0) {
    throw new ApiError("conflict", { message: "This report was already resolved.", details: { reason: "already_resolved" } });
  }
  const wire = toReportRow(row);
  return { row: wire, targetType: wire.targetType };
}
