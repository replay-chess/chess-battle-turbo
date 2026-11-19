// CO-9 POST /api/coach/messages/{ref}/stop (phase-07 plan D19, §7.2, §11.1): the Stop beacon (`navigator.sendBeacon`,
// empty body). Auth `owner`: stopping your own stream is always allowed, also after the membership lapsed. The owner
// probe is the one statement: it sets `stopRequestedAt` while the answer is STREAMING (the stream loop reads it), is a
// no-op on a finished answer, and finds nothing for another member's or an unknown message (404). 204 otherwise.
import { coachEndpoints } from "@repo/contracts/http/registry";
import { route, type RouteSpec } from "@/lib/api/route";
import { coachEnabled } from "@/lib/coach/context.server";
import { requestStop } from "@/lib/coach/threads.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const spec: RouteSpec<typeof coachEndpoints.stop> = {
  ...coachEndpoints.stop,
  owner: async (ctx) => {
    const viewer = ctx.viewer!;
    if (!(await coachEnabled(viewer))) return false;
    return (await requestStop(rawDb(prisma), viewer, ctx.params.ref, ctx.now)) !== "not_found";
  },
};

export const POST = route(spec, async () => undefined);
