// The `(app)` layout's PWA islands, NEXT_PUBLIC_PWA_V3 ON (phase-11 plan D11, D13, D14, §5.1): the service-worker
// island that posts the viewer's ref (WP-E), the update prompt (WP-E) and the install prompt (WP-H). Members only.
// Variant point: compiled in place of ./app-pwa.pwa-off.tsx (config/build/p11.mjs, tag `pwa`).
import { AppSwBoot } from "@/components/pwa/AppSwBoot";
import { InstallPromptRoot } from "@/components/pwa/InstallPromptRoot";
import { SavedCopyNotice } from "@/components/pwa/SavedCopyNotice";
import { UpdatePromptRoot } from "@/components/system/UpdatePromptRoot";

export function AppPwaRoots({ userRef }: { userRef: string | null }) {
  return (
    <>
      <AppSwBoot userRef={userRef} />
      <UpdatePromptRoot />
      <SavedCopyNotice />
      <InstallPromptRoot />
    </>
  );
}
