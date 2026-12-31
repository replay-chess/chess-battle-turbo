// INT-9 `GET /api/internal/tournaments/schedule` (phase-12 plan §7.4, D12-10, D-E): every engine tournament (slug set)
// that is LOBBY and starts within 7 days or is ACTIVE, as ScheduleItem. Socket-signed (kid `ws`,
// lib/auth/internal-socket.ts). Served from the Data Cache (3,600 s, tag `tournaments:schedule`, which every lifecycle
// write revalidates), so the socket's boot load and hourly re-sync cost no statement unless a tournament changed.
import { tournamentsEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { requireSocketSignature } from "@/lib/auth/internal-socket";
import { getSchedule } from "@/lib/realtime/tournament-schedule";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(tournamentsEndpoints.internalSchedule, async (ctx) => {
  requireSocketSignature(ctx.req, undefined);
  return { items: await getSchedule(ctx.now) };
});
