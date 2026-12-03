// The Settings gate for /settings/account, run here (outside this segment's loading.tsx Suspense boundary) so the 404
// with `account-v3` off and the sign-in redirect are real HTTP answers (INTEGRATE-2 §2.2). Every signed-in user may
// open Account: it is where non-members land from the member-only sections (NON_MEMBER_SETTINGS_TARGET, D14).
import { settingsGate } from "../gate";

export default async function AccountSettingsLayout({ children }: { children: React.ReactNode }) {
  await settingsGate("/settings/account");
  return children;
}
