// DEV-2 `GET /api/dev/jobs?mine=1&kind=` (test hook `dev-jobs`, phase-10 plan §7.1, §12.5): the signed-in caller's job
// rows, newest first (≤ 200): kind, status, priority, dedupe key, runAt, payload and result. Never another member's
// rows (`mine=1` is the only scope; without it the answer is the same). Only with testHooksEnabled() and
// `x-e2e-token`; 404 otherwise. Not a route() handler (as /api/dev/notifications).
import { NextResponse, type NextRequest } from "next/server";
import { DevJobsQuery } from "@repo/contracts/http/account";
import { errorResponse } from "@/lib/auth/error-response";
import { tokenMatchesSecret } from "@/lib/auth/secrets";
import { testHooksEnabled } from "@/lib/env-server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!testHooksEnabled() || !tokenMatchesSecret(req.headers.get("x-e2e-token"), process.env.E2E_TEST_TOKEN)) {
    return errorResponse("not_found", "Not found.");
  }
  const query = DevJobsQuery.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!query.success) return errorResponse("validation_failed", "Bad query.");
  const { getViewer } = await import("@/lib/auth/viewer");
  const viewer = await getViewer();
  if (!viewer) return errorResponse("unauthorized", "Sign in first.");
  const [{ Prisma }, { prisma }] = await Promise.all([import("@repo/db"), import("@/lib/prisma")]);
  const kind = query.data.kind;
  const rows = await prisma.$queryRaw<
    { kind: string; status: string; priority: number; dedupeKey: string | null; runAt: Date; payload: unknown; result: unknown }[]
  >(Prisma.sql`SELECT kind::text AS kind, status::text AS status, priority, "dedupeKey", "runAt", payload, result
                 FROM jobs WHERE "userId" = ${viewer.id} ${kind ? Prisma.sql`AND kind::text = ${kind}` : Prisma.empty}
                ORDER BY "createdAt" DESC, id DESC LIMIT 200`);
  const items = rows.map((r) => ({ ...r, runAt: r.runAt.toISOString(), result: r.result ?? null }));
  return NextResponse.json({ data: { items } }, { headers: { "cache-control": "no-store" } });
}
