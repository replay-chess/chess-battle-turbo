// DEV-4 `GET /api/dev/notifications?kind=` (test hook `dev-notifications`, phase-10 plan §7.11): the signed-in caller's
// notification rows, newest first (≤ 100), with the email dry-run transport's record of each sent email (subject,
// headers incl. List-Unsubscribe, masked recipient; stored by the worker in `data.email`). Never another member's rows.
// Only with testHooksEnabled() and `x-e2e-token`; 404 otherwise. Not a route() handler (as /api/dev/emit).
import { NextResponse, type NextRequest } from "next/server";
import { NotificationKind } from "@repo/contracts/http/notifications";
import { errorResponse } from "@/lib/auth/error-response";
import { tokenMatchesSecret } from "@/lib/auth/secrets";
import { testHooksEnabled } from "@/lib/env-server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!testHooksEnabled() || !tokenMatchesSecret(req.headers.get("x-e2e-token"), process.env.E2E_TEST_TOKEN)) {
    return errorResponse("not_found", "Not found.");
  }
  const { getViewer } = await import("@/lib/auth/viewer");
  const viewer = await getViewer();
  if (!viewer) return errorResponse("unauthorized", "Sign in first.");
  const rawKind = req.nextUrl.searchParams.get("kind");
  const kind = rawKind === null ? null : NotificationKind.safeParse(rawKind);
  if (kind && !kind.success) return errorResponse("validation_failed", "Unknown notification kind.");
  const [{ Prisma }, { prisma }] = await Promise.all([import("@repo/db"), import("@/lib/prisma")]);
  const rows = await prisma.$queryRaw<
    { ref: string; kind: string; title: string; body: string; url: string | null; pushStatus: string; emailStatus: string; createdAt: Date; data: Record<string, unknown> | null }[]
  >(Prisma.sql`SELECT "referenceId" AS ref, kind::text AS kind, title, body, url, "pushStatus"::text AS "pushStatus",
                      "emailStatus"::text AS "emailStatus", "createdAt", data
                 FROM notifications WHERE "userId" = ${viewer.id} ${kind?.success ? Prisma.sql`AND kind = ${kind.data}::"NotificationKind"` : Prisma.empty}
                ORDER BY "createdAt" DESC, id DESC LIMIT 100`);
  const items = rows.map((r) => ({
    id: r.ref,
    kind: r.kind,
    title: r.title,
    body: r.body,
    url: r.url,
    pushStatus: r.pushStatus,
    emailStatus: r.emailStatus,
    createdAt: r.createdAt.toISOString(),
    email: r.data && typeof r.data === "object" && "email" in r.data ? r.data.email : null,
  }));
  return NextResponse.json({ data: { items } }, { headers: { "cache-control": "no-store" } });
}
