// `/delete-account` with NEXT_PUBLIC_PUBLIC_V3 ON (docs/native 12 §8 item 4): the legal template. A variant point:
// compiled in place of ./DeleteAccountPage.p11-off.tsx by config/build/p11.mjs. Static; the text is
// content/legal/delete-account.ts.
import { LegalLayout } from "@/components/marketing/LegalLayout";
import { DELETE_ACCOUNT } from "@/content/legal/delete-account";

export function DeleteAccountPage() {
  return <LegalLayout doc={DELETE_ACCOUNT} />;
}
