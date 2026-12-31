// The Settings gate for /settings/notifications, run here (outside this segment's loading.tsx Suspense boundary) so the
// 404 with `account-v3` off, the sign-in redirect and the non-member redirect (App group, D14) are real HTTP answers,
// not a streamed 200 with a client-side not-found/redirect. getViewer/getFlags are per-request cached.
import { memberSectionGate } from "../gate";

export default async function NotificationsSettingsLayout({ children }: { children: React.ReactNode }) {
  await memberSectionGate("notifications");
  return children;
}
