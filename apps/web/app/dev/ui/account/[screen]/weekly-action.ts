"use server";
// The weekly digest's dev "send now" (phase-10 plan §12.9 item 6) as a server action: a POST that Next checks against
// the page's Origin, never a GET side effect (verify-2 N2). Dev and test builds only (devRoutesEnabled), a signed-in
// viewer with account-v3 on; idempotent per zone and ISO week (lib/notify/dev-weekly.server.ts). Redirects back to the
// page with the queued job's id (or `none` when this week's dev run already exists).
import { notFound, redirect } from "next/navigation";
import { devRoutesEnabled } from "@/lib/env";

export async function sendWeeklyNowAction(): Promise<void> {
  if (!devRoutesEnabled()) notFound();
  const [{ getViewer }, { getFlags }] = await Promise.all([import("@/lib/auth/viewer"), import("@/lib/flags")]);
  const viewer = await getViewer();
  if (!viewer) redirect("/dev/ui/account/notify?send=weekly");
  if (!(await getFlags(viewer))["account-v3"]) notFound();
  const { sendWeeklyDigestNow } = await import("@/lib/notify/dev-weekly.server");
  const out = await sendWeeklyDigestNow(viewer.user.timeZone, new Date());
  redirect(`/dev/ui/account/notify?send=weekly&job=${out.jobId ?? "none"}`);
}
