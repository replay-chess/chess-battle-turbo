// /settings/membership (phase-10 plan §4.15, §5.2 "Membership page and modals", §5.7): the plan card from the server
// (`getMembershipWithFacts`: `deriveMembershipView` over the viewer row, 0 extra statements but one audit read for a
// cancelling member (its "You cancelled on" date, FIX-1); no payment
// provider call, `x-rc-now` aware in non-prod), the billing card client-side (BIL-4). Inside the Settings shell (the
// layout two levels up); `account-v3` off → 404 (./layout.tsx). Every signed-in user may open it.
import type { Metadata } from "next";
import { CreditCard } from "lucide-react";
import { requestNow } from "@/lib/api/now";
import { getMembershipWithFacts } from "@/lib/billing/membership.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@repo/db";
import { createMetadata } from "@/lib/seo";
import { MembershipScreen } from "@/features/membership/MembershipScreen";
import { SettingsDetail } from "@/features/settings/SettingsDetail";
import { settingsGate } from "../gate";

export const metadata: Metadata = createMetadata({
  title: "Membership · Settings",
  description: "Your plan, billing and invoices.",
  path: "/settings/membership",
  noIndex: true,
});

export default async function SettingsMembershipPage() {
  const { viewer } = await settingsGate("/settings/membership");
  const view = await getMembershipWithFacts(viewer, await requestNow(), rawDb(prisma));
  // The cancel offer's count ("41 saved mistakes stay", §4.16): the bank's visible rows, read only when Cancel is offered.
  const savedMistakes = view.actions.cancel ? await savedMistakeCount(viewer.id) : null;
  return (
    <SettingsDetail title="Membership" icon={CreditCard} testId="settings-section-membership">
      <MembershipScreen initial={view} timeZone={viewer.billing.row?.timeZone ?? "UTC"} savedMistakes={savedMistakes} />
    </SettingsDetail>
  );
}

/** The member's Mistake Bank (visible rows; `mistakes ("userId")` index). */
async function savedMistakeCount(userId: bigint): Promise<number> {
  const [row] = await rawDb(prisma).$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM mistakes WHERE "userId" = ${userId} AND "hiddenAt" IS NULL`);
  return row?.n ?? 0;
}
