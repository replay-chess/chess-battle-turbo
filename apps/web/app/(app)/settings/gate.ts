// The Settings gates (phase-10 plan §4.5, §11.1, D14). `account-v3` off → 404 (no /settings page before Phase 10).
// Signed out → sign-in with the return path. The member-only sections send a non-member to Settings › Account
// (never to /pricing from here); Training also needs P5's `train` flag.
import "server-only";
import { notFound, redirect } from "next/navigation";
import { NON_MEMBER_SETTINGS_TARGET } from "@/lib/auth/route-classes/p10";
import { getViewer, type Viewer } from "@/lib/auth/viewer";
import { getFlags } from "@/lib/flags";

export type MemberSection = "board" | "pieces" | "sounds" | "appearance" | "training" | "notifications";

export async function settingsGate(path: string): Promise<{ viewer: Viewer; flags: Awaited<ReturnType<typeof getFlags>> }> {
  const viewer = await getViewer();
  const flags = await getFlags(viewer);
  if (!flags["account-v3"]) notFound();
  if (!viewer) redirect(`/sign-in?redirect_url=${encodeURIComponent(path)}`);
  return { viewer, flags };
}

export async function memberSectionGate(section: MemberSection): Promise<{ viewer: Viewer; flags: Awaited<ReturnType<typeof getFlags>> }> {
  const gate = await settingsGate(`/settings/${section}`);
  if (!gate.viewer.entitlement.member) redirect(NON_MEMBER_SETTINGS_TARGET);
  if (section === "training" && !gate.flags.train) redirect("/settings");
  return gate;
}
