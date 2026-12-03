// The Settings gate for /settings, run here (outside this segment's loading.tsx Suspense boundary) so the 404 with
// `account-v3` off and the sign-in redirect are real HTTP answers, not a streamed 200 with a client-side
// not-found/redirect. The page repeats the call for its data; getViewer/getFlags are per-request cached.
import { settingsGate } from "../gate";

export default async function AllSettingsLayout({ children }: { children: React.ReactNode }) {
  await settingsGate("/settings");
  return children;
}
