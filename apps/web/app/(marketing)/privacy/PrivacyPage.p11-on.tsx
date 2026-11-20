// `/privacy` with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan S10; board V3Legal). A variant point: compiled in place of
// ./PrivacyPage.p11-off.tsx by config/build/p11.mjs. Static; the document is content/legal/privacy.ts on the legal template.
import { LegalLayout } from "@/components/marketing/LegalLayout";
import { PRIVACY } from "@/content/legal/privacy";

export function PrivacyPage() {
  return <LegalLayout doc={PRIVACY} />;
}
