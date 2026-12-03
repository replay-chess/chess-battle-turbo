// /settings/notifications (phase-10 plan §4.10, §5.2 "Settings › Notifications and the prompt"): members only (a
// non-member goes to Settings › Account, D14). First paint: the synced preferences (seeded by the Settings layout),
// the member's devices (ME-9a, one `push_subscriptions` read seeded into `qk.push.subscriptions()`), the stored zone
// (the layout's cached shell read) and the VAPID public key read here on the server (lib/p10/env.server.ts), so the
// browser subscribes with this deployment's key. The push state itself is computed on the client after mount.
import type { Metadata } from "next";
import { HydrationBoundary } from "@tanstack/react-query";
import { NotificationsSection } from "@/features/notifications/NotificationsSection";
import { DEBUG_REMINDER_PARAM, debugReminderEnabled } from "@/features/notifications/debug-reminder";
import { qk } from "@/lib/api/keys";
import { isNonProdApp } from "@/lib/billing/products";
import { getSettingsShellData } from "@/lib/data/settings";
import { logger } from "@/lib/logger";
import { listSubscriptions } from "@/lib/notify/subscriptions.server";
import { P10EnvError, p10WebEnv } from "@/lib/p10/env.server";
import { prisma } from "@/lib/prisma";
import { dehydrateFor, getServerQueryClient } from "@/lib/query/server";
import { createMetadata } from "@/lib/seo";
import { memberSectionGate } from "../gate";

export const metadata: Metadata = createMetadata({
  title: "Notifications · Settings",
  description: "Push and email notifications, the daily training reminder and quiet hours.",
  path: "/settings/notifications",
  noIndex: true,
});

function vapidPublicKey(): string | null {
  try {
    return p10WebEnv().vapidPublicKey;
  } catch (err) {
    if (!(err instanceof P10EnvError)) throw err;
    logger.error(`settings/notifications: push is off (${err.message})`);
    return null;
  }
}

export default async function SettingsNotificationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { viewer, flags } = await memberSectionGate("notifications");
  const [shell, devices, query] = await Promise.all([getSettingsShellData(viewer), listSubscriptions(prisma, viewer.id), searchParams]);
  const qc = getServerQueryClient();
  qc.setQueryData(qk.push.subscriptions(), { items: devices });
  return (
    <HydrationBoundary state={dehydrateFor(qc)}>
      <NotificationsSection
        timeZone={shell.timeZone}
        vapidPublicKey={vapidPublicKey()}
        trainingOn={viewer.entitlement.member && !!flags.train}
        debugReminder={debugReminderEnabled(query[DEBUG_REMINDER_PARAM], isNonProdApp())}
      />
    </HydrationBoundary>
  );
}
