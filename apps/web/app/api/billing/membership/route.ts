// BIL-3 `GET /api/billing/membership` (phase-10 plan §7.1, §7.3, §5.5): the viewer's membership view, DATABASE ONLY —
// `deriveMembershipView` over the viewer row route() already read (0 extra statements; it never calls the payment
// provider). `private-etag`: the tag is "<state>.<subscriptionUpdatedAt>" plus the trial day and pause phase, so the
// return polls (§5.5) cost a 304 until something changed. 404 while `account-v3` is off for the viewer.
import type { MembershipView } from "@repo/contracts/http/billing";
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { getMembership, getMembershipWithFacts, membershipEtag } from "@/lib/billing/membership.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(
  {
    ...accountEndpoints.billingMembership,
    gate: accountV3Gate,
    etag: (data) => membershipEtag(data as MembershipView),
    etagProbe: async (ctx) => membershipEtag(getMembership(ctx.viewer!, ctx.now)),
  },
  async (ctx) => getMembershipWithFacts(ctx.viewer!, ctx.now, rawDb(prisma)),
);
