// `/cookies` with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan S10; board V3Legal). A variant point: compiled in place of
// ./CookiesPage.p11-off.tsx by config/build/p11.mjs. Static; the document is content/legal/cookies.ts on the legal template.
import { LegalLayout } from "@/components/marketing/LegalLayout";
import { COOKIES } from "@/content/legal/cookies";

export function CookiesPage() {
  return <LegalLayout doc={COOKIES} />;
}
