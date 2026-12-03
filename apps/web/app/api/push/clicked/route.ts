// ME-18 `POST /api/push/clicked` (phase-10 plan §7.1, §7.3, §7.6): the service worker's beacon when a notification is
// clicked (`{ id, sig }`, `text/plain` JSON accepted, no credentials). `sig` = HMAC(PUSH_CLICK_SECRET, id); a valid one
// sets `clickedAt` once (`WHERE "clickedAt" IS NULL`). Always 204 (a beacon has no reader; a bad signature changes
// nothing and reveals nothing).
import { PushClickedBody } from "@repo/contracts/http/notifications";
import { accountEndpoints } from "@repo/contracts/http/registry";
import { Prisma } from "@repo/db";
import { verifyPushClick } from "@repo/domain/notify/tokens";
import { route } from "@/lib/api/route";
import { captureNotifyServerEvent } from "@/lib/notify/telemetry.server";
import { p10WebEnv } from "@/lib/p10/env.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 10; // phase-10 plan §7.1

const MAX_BYTES = 512;

export const POST = route(accountEndpoints.pushClicked, async (ctx) => {
  const secret = p10WebEnv().pushClickSecret;
  const text = await ctx.req.text().catch(() => "");
  if (!secret || text.length === 0 || Buffer.byteLength(text) > MAX_BYTES) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const body = PushClickedBody.safeParse(json);
  if (!body.success || !verifyPushClick(body.data.id, body.data.sig, secret)) return undefined;
  const rows = await prisma.$queryRaw<{ kind: string; userRef: string }[]>(Prisma.sql`
    UPDATE notifications n SET "clickedAt" = (${ctx.now.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      FROM users u WHERE n."referenceId" = ${body.data.id} AND n."clickedAt" IS NULL AND u.id = n."userId"
    RETURNING n.kind::text AS kind, u."referenceId" AS "userRef"`);
  const hit = rows[0];
  if (hit) ctx.after(() => captureNotifyServerEvent("notification_clicked", { kind: hit.kind }, hit.userRef));
  return undefined;
});
