// SYS-7 `GET /api/usernames/availability?u=` (phase-10 plan §7.1, §8.6): whether a handle is free for the signed-in
// caller. `invalid` and `reserved` answer without a database read; otherwise one statement (another user, another
// user's handle of the last 90 days, the caller's cooldown) and, for `taken`, one more for the first free suggestion.
// `no-store`; limited 30 / 60 s per user. 404 while `account-v3` is off for the viewer.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { accountV3Gate } from "@/lib/services/profile";
import { usernameAvailability } from "@/lib/services/username";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route({ ...accountEndpoints.usernameAvailability, gate: accountV3Gate }, async (ctx) =>
  usernameAvailability(rawDb(prisma), ctx.viewer!, ctx.query.u, ctx.now),
);
