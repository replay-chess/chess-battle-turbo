// DEV-5 `GET /api/dev/account-deletions/latest[?ref=<deleted member's old user ref>]` (test hook
// `dev-account-deletions`, phase-10 plan §7.1, §12.5): the newest `account_deletions` row — with `ref`, the newest one
// of that member (matched by its peppered hash, so parallel e2e runs never read each other's) — as step states and
// timestamps. The hashes leave the server only as a 12-character prefix (enough to tell rows apart); the sealed
// address, the Clerk id and the provider ids never do. Only with testHooksEnabled() and `x-e2e-token`; 404 otherwise.
// Needs no session: the deleted member has none any more (the opponent's or a guest's context asks).
import { NextResponse, type NextRequest } from "next/server";
import { Ref } from "@repo/contracts/http/common";
import { errorResponse } from "@/lib/auth/error-response";
import { tokenMatchesSecret } from "@/lib/auth/secrets";
import { testHooksEnabled } from "@/lib/env-server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!testHooksEnabled() || !tokenMatchesSecret(req.headers.get("x-e2e-token"), process.env.E2E_TEST_TOKEN)) {
    return errorResponse("not_found", "Not found.");
  }
  const rawRef = req.nextUrl.searchParams.get("ref");
  const ref = rawRef === null ? null : Ref.safeParse(rawRef);
  if (ref && !ref.success) return errorResponse("validation_failed", "Bad ref.");
  const [{ Prisma }, { prisma }, { userRefHash }] = await Promise.all([
    import("@repo/db"),
    import("@/lib/prisma"),
    import("@/lib/services/account-deletion"),
  ]);
  const rows = await prisma.$queryRaw<
    { id: string; source: string; userRefHash: string; emailHash: string; steps: Record<string, { status: string; attempts: number }>; requestedAt: Date; completedAt: Date | null }[]
  >(Prisma.sql`SELECT id, source, "userRefHash", "emailHash", steps, "requestedAt", "completedAt" FROM account_deletions
                ${ref?.success ? Prisma.sql`WHERE "userRefHash" = ${userRefHash(ref.data)}` : Prisma.empty}
                ORDER BY "requestedAt" DESC, id DESC LIMIT 1`);
  const row = rows[0];
  if (!row) return errorResponse("not_found", "No deletion yet.");
  const steps = Object.fromEntries(Object.entries(row.steps).map(([k, v]) => [k, { status: v.status, attempts: v.attempts }]));
  const data = {
    id: row.id,
    source: row.source,
    userRefHash: row.userRefHash.slice(0, 12),
    emailHash: row.emailHash.slice(0, 12),
    steps,
    createdAt: row.requestedAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
  return NextResponse.json({ data }, { headers: { "cache-control": "no-store" } });
}
