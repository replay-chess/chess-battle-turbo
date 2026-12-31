// The Settings gate for /settings/pieces, run here (outside this segment's loading.tsx Suspense boundary) so the 404 with
// `account-v3` off, the sign-in redirect and the non-member redirect are real HTTP answers, not a streamed 200 with a
// client-side not-found/redirect. The page repeats the call for its data; getViewer/getFlags are per-request cached.
import { memberSectionGate } from "../gate";

export default async function PiecesSettingsLayout({ children }: { children: React.ReactNode }) {
  await memberSectionGate("pieces");
  return children;
}
