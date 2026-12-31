// The Settings gate for /settings/membership, run here (outside this segment's loading.tsx Suspense boundary) so the
// 404 with `account-v3` off and the sign-in redirect are real HTTP answers (INTEGRATE-2 §2.2). Every signed-in user may
// open Membership (non-members included, §11.4); a paused member lands here from member pages (middleware, §11.4).
import { settingsGate } from "../gate";

export default async function MembershipSettingsLayout({ children }: { children: React.ReactNode }) {
  await settingsGate("/settings/membership");
  return children;
}
