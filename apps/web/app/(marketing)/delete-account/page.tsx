// `/delete-account` (docs/native 12-toolchain-and-stores.md §8 item 4; Google Play's account-deletion address): public,
// static, in every build. A Phase 11 variant point like /terms: DeleteAccountPage.p11-off.tsx is the pre-v3 template,
// p11-on the v3 one (config/build/p11.mjs). The text is content/legal/delete-account.ts.
import type { Metadata } from "next";
import { DELETE_ACCOUNT } from "@/content/legal/delete-account";
import { createMetadata } from "@/lib/seo";
import { DeleteAccountPage } from "./DeleteAccountPage.p11-off";

export const metadata: Metadata = createMetadata({
  title: DELETE_ACCOUNT.title,
  description: DELETE_ACCOUNT.description,
  path: DELETE_ACCOUNT.href,
});

export default function DeleteAccountRoute() {
  return <DeleteAccountPage />;
}
