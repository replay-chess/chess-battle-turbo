// `/profile/edit` (phase-10 plan §4.4, §5.2 "Profile edit"): signed in, members and non-members (the P10 non-member
// allow-list). One statement (ME-6a's row) seeds `qk.profile.mine()`. `account-v3` off → 404 (the route did not exist).
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { HydrationBoundary } from "@tanstack/react-query";
import { MarketingFrame } from "@/features/profile/MarketingFrame";
import { ProfileEditScreen } from "@/features/profile-edit/ProfileEditScreen";
import { countryOptions } from "@/features/profile-edit/form";
import { qk } from "@/lib/api/keys";
import { requestNow } from "@/lib/api/now";
import { getViewer } from "@/lib/auth/viewer";
import { getFlags } from "@/lib/flags";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { dehydrateFor, getServerQueryClient } from "@/lib/query/server";
import { getMyProfile } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Edit Profile", robots: { index: false, follow: false } };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function ProfileEditPage({ searchParams }: { searchParams: SearchParams }) {
  const viewer = await getViewer();
  if (!viewer) redirect("/sign-in?redirect_url=%2Fprofile%2Fedit");
  if (!(await getFlags(viewer))["account-v3"]) notFound();
  const profile = await getMyProfile(rawDb(prisma), viewer, await requestNow());
  const sp = await searchParams;
  const claim = (Array.isArray(sp.claim) ? sp.claim[0] : sp.claim) === "1" || profile.username === null;
  const qc = getServerQueryClient();
  qc.setQueryData(qk.profile.mine(), profile);
  return (
    <HydrationBoundary state={dehydrateFor(qc)}>
      <MarketingFrame testId="profile-edit-marketing">
        <ProfileEditScreen initial={profile} claim={claim} countries={countryOptions()} />
      </MarketingFrame>
    </HydrationBoundary>
  );
}
