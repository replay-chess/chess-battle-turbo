// The Settings DAL (phase-10 plan §5.2 "Settings shell and Board / Pieces / Sounds / Appearance / Training", §5.7).
// Server-only, React cache() per request.
//
//   getSettingsShellData(viewer)  the shell's first paint: the synced document (one `user_settings` PK read, shared
//                                 with <PrefsBootstrap> through getPrefs' cache) and every row summary that does not
//                                 come from prefs, computed from the viewer row already read for the request (email,
//                                 linked accounts, entitlement): 0 further statements.
//   getTrainingSettings(viewer)   Settings › Training: P5's training profile (one `training_profiles` PK read; the
//                                 seed in memory when the member has no row yet) and the stored zone.
import "server-only";
import { cache } from "react";
import type { TrainPrefs } from "@repo/contracts/http/train";
import type { Viewer } from "@/lib/auth/viewer";
import { getPrefs } from "@/lib/data/prefs";
import { sectionsSeedOf } from "@/lib/prefs/seed";
import type { SectionPrefs } from "@/lib/prefs/store";
import { timeZoneOf } from "@/lib/train/day.server";
import { trainDeps } from "@/lib/train/db.server";
import { readProfile } from "@/lib/train/profile.server";
import { connectedSummary, maskEmail, membershipRowSummary } from "@/features/settings/summaries";
import { getMembership } from "@/lib/billing/membership.server";
import { requestNow } from "@/lib/api/now";

export interface SettingsShellData {
  sections: SectionPrefs;
  version: number;
  /** "r••••@gmail.com". */
  emailMasked: string;
  connected: string;
  membership: string;
  /** Members see every section; others the Account group only (D14). */
  member: boolean;
  timeZone: string;
  /** The own profile link ("Your profile"; WP1 swaps the shell's `/profile` for `/@{username}`). */
  profileHref: string;
  displayName: string;
  avatarUrl: string | null;
}

export const getSettingsShellData = cache(async (viewer: Viewer): Promise<SettingsShellData> => {
  const data = await getPrefs(viewer);
  return {
    sections: sectionsSeedOf(data),
    version: data.version,
    emailMasked: maskEmail(viewer.user.email),
    connected: connectedSummary(viewer.accounts ?? []),
    membership: membershipListSummary(viewer, await requestNow()),
    member: viewer.entitlement.member,
    timeZone: timeZoneOf(viewer),
    profileHref: "/profile",
    displayName: viewer.user.name,
    avatarUrl: viewer.user.avatarUrl ?? null,
  };
});

/**
 * The list row's membership line from the SAME view as the Membership page's plan card (getMembership: 0 statements,
 * the viewer row carries the columns), so the two never disagree (verify-2 UI N7: "Coaching · monthly" beside a
 * yearly card while switching; "No membership" beside "Coaching · Ended"). A hand-built viewer without a billing row
 * keeps the entitlement summary.
 */
function membershipListSummary(viewer: Viewer, now: Date): string {
  if (!viewer.billing?.row) return membershipRowSummary(viewer.entitlement);
  return getMembership(viewer, now).summary;
}

export const getTrainingSettings = cache(async (viewer: Viewer): Promise<TrainPrefs> => {
  const profile = await readProfile(trainDeps().db, viewer);
  return {
    timeZone: timeZoneOf(viewer),
    dayStartHour: profile.dayStartHour,
    releaseHour: profile.releaseHour,
    bankDailyCap: profile.bankDailyCap,
    newPerDay: profile.newPerDay,
    autoGrade: profile.autoGrade,
  };
});
