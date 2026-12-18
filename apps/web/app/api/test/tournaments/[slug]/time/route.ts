// TH-1 `POST /api/test/tournaments/{slug}/time` `{ startsInSec?, endsInSec?, lateJoinInSec? }` (phase-12 plan §7.12,
// test hook `test-tournament-time`): moves a tournament's clock relative to now so a spec never waits ten minutes.
// `startsInSec` (LOBBY): the start, the lobby opening (start − 60 min) and the late-entry end (start + duration − 10 min),
// with the reminder rows moved; `endsInSec` (ACTIVE): the end, and the late-entry end (end − 10 min unless
// `lateJoinInSec` names it). Then WS-7 so the socket re-arms its timers, and the purges. Only with testHooksEnabled()
// and `x-e2e-token` (timing-safe); 404 otherwise and in production. Not a route() handler.
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { errorResponse } from "@/lib/auth/error-response";
import { tokenMatchesSecret } from "@/lib/auth/secrets";
import { testHooksEnabled } from "@/lib/env-server";

export const dynamic = "force-dynamic";

const Body = z.strictObject({
  startsInSec: z.number().int().min(-86_400).max(30 * 86_400).optional(),
  endsInSec: z.number().int().min(-86_400).max(86_400).optional(),
  lateJoinInSec: z.number().int().min(-86_400).max(86_400).optional(),
});

export async function POST(req: NextRequest, rc: { params: Promise<{ slug: string }> }): Promise<NextResponse> {
  if (!testHooksEnabled() || !tokenMatchesSecret(req.headers.get("x-e2e-token"), process.env.E2E_TEST_TOKEN)) {
    return errorResponse("not_found", "Not found.");
  }
  const { slug } = await rc.params;
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return errorResponse("invalid_json", "The request body is not valid JSON.");
  }
  const body = Body.safeParse(raw);
  if (!body.success) return errorResponse("validation_failed", "Bad body.");
  const [{ Prisma }, { prisma }, { rawDb }, { purgeTournament }, { pushSchedule }, reminders, limits, { dispatchWriter, kickReminder }] =
    await Promise.all([
      import("@repo/db"),
      import("@/lib/prisma"),
      import("@/lib/games/snapshot.server"),
      import("@/lib/data/tournaments"),
      import("@/lib/realtime/tournament-schedule"),
      import("@repo/domain/tournaments/reminders"),
      import("@repo/domain/tournaments/limits"),
      import("@/lib/data/tournament-reminders"),
    ]);
  const now = new Date();
  const ts = (d: Date) => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  const out = await prisma.$transaction(async (tx) => {
    const db = rawDb(tx);
    const rows = await db.$queryRaw<{ id: bigint; ref: string; status: string; durationMinutes: number }[]>(
      Prisma.sql`SELECT id, "referenceId" AS ref, status::text AS status, "durationMinutes" FROM tournaments WHERE slug = ${slug} FOR UPDATE`,
    );
    const t = rows[0];
    if (!t) return null;
    let reminderAt: Date | null = null;
    if (body.data.startsInSec !== undefined && t.status === "LOBBY") {
      const startsAt = new Date(now.getTime() + body.data.startsInSec * 1000);
      const lateJoin =
        body.data.lateJoinInSec !== undefined
          ? new Date(now.getTime() + body.data.lateJoinInSec * 1000)
          : limits.lateJoinUntilFor(limits.endsAtFor(startsAt, Number(t.durationMinutes)));
      await db.$executeRaw(Prisma.sql`
        UPDATE tournaments SET "scheduledStartAt" = ${ts(startsAt)}, "lobbyOpensAt" = ${ts(limits.lobbyOpensAtFor(startsAt))},
               "lateJoinUntil" = ${ts(lateJoin)}, "updatedAt" = ${ts(now)} WHERE id = ${t.id}::bigint`);
      const runAt = reminders.reminderRunAt(startsAt, now);
      if ((await db.$executeRaw(reminders.moveRemindersSql(BigInt(t.id), t.ref, runAt))) > 0) {
        await dispatchWriter(db, runAt);
        reminderAt = runAt;
      }
    }
    if (body.data.endsInSec !== undefined && t.status === "ACTIVE") {
      const endsAt = new Date(now.getTime() + body.data.endsInSec * 1000);
      const lateJoin =
        body.data.lateJoinInSec !== undefined ? new Date(now.getTime() + body.data.lateJoinInSec * 1000) : limits.lateJoinUntilFor(endsAt);
      await db.$executeRaw(Prisma.sql`
        UPDATE tournaments SET "endsAt" = ${ts(endsAt)}, "lateJoinUntil" = ${ts(lateJoin)}, "updatedAt" = ${ts(now)}
         WHERE id = ${t.id}::bigint`);
    } else if (body.data.lateJoinInSec !== undefined && t.status === "ACTIVE") {
      await db.$executeRaw(Prisma.sql`
        UPDATE tournaments SET "lateJoinUntil" = ${ts(new Date(now.getTime() + body.data.lateJoinInSec * 1000))}, "updatedAt" = ${ts(now)}
         WHERE id = ${t.id}::bigint`);
    }
    return { status: t.status, reminderAt };
  });
  if (!out) return errorResponse("not_found", "Not found.");
  const armed = await pushSchedule({ slugs: [slug], now });
  await purgeTournament(slug, ["list", "detail", "schedule"]);
  if (out.reminderAt) await kickReminder(out.reminderAt);
  return NextResponse.json({ data: { slug, status: out.status.toLowerCase(), armed } }, { headers: { "cache-control": "no-store" } });
}
