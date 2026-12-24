// /settings/account (phase-10 plan §4.12, §5.2 "Settings › Account", §5.7; board V4SettingsAccount): every signed-in
// user (non-members land here from the member-only sections, D14); `account-v3` off → 404 (./layout.tsx), as before
// Phase 10 (no /settings/account page existed). First paint: the masked email and the zone from the shell's cached
// read (0 statements), the own profile (ME-6a's one read, seeded into `qk.profile.mine()`) and the newest export row
// (one PK-prefix read of `data_export_jobs`, seeded into `qk.account.exportStatus()`). The Clerk-only facts (password,
// Google) come from `useUser()` after mount.
import type { Metadata } from "next";
import { HydrationBoundary } from "@tanstack/react-query";
import { AccountSection } from "@/features/account/AccountSection";
import { qk } from "@/lib/api/keys";
import { requestNow } from "@/lib/api/now";
import { websiteAiPermission } from "@/lib/coach/ai-permission.server";
import { getSettingsShellData } from "@/lib/data/settings";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { dehydrateFor, getServerQueryClient } from "@/lib/query/server";
import { createMetadata } from "@/lib/seo";
import { getExportStatus } from "@/lib/services/export";
import { getMyProfile } from "@/lib/services/profile";
import { settingsGate } from "../gate";

export const metadata: Metadata = createMetadata({
  title: "Account · Settings",
  description: "Email, password, username, who can see your games, your data and deleting your account.",
  path: "/settings/account",
  noIndex: true,
});

export default async function SettingsAccountPage() {
  const { viewer } = await settingsGate("/settings/account");
  const now = await requestNow();
  const db = rawDb(prisma);
  const [shell, profile, exportStatus, aiAllowed] = await Promise.all([
    getSettingsShellData(viewer),
    getMyProfile(db, viewer, now),
    getExportStatus(db, viewer, now),
    websiteAiPermission(viewer.id),
  ]);
  const qc = getServerQueryClient();
  qc.setQueryData(qk.profile.mine(), profile);
  qc.setQueryData(qk.account.exportStatus(), exportStatus);
  return (
    <HydrationBoundary state={dehydrateFor(qc)}>
      <AccountSection emailMasked={shell.emailMasked} fmt={{ timeZone: shell.timeZone }} aiAllowed={aiAllowed} />
    </HydrationBoundary>
  );
}
