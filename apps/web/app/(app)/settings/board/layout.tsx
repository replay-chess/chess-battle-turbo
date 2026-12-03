// The Settings gate for /settings/board, run here (outside this segment's loading.tsx Suspense boundary) so the 404 with
// `account-v3` off, the sign-in redirect and the non-member redirect are real HTTP answers, not a streamed 200 with a
// client-side not-found/redirect. The page repeats the call for its data; getViewer/getFlags are per-request cached.
import { memberSectionGate } from "../gate";

export default async function BoardSettingsLayout({ children }: { children: React.ReactNode }) {
  await memberSectionGate("board");
  return children;
}
