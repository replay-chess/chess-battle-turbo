// /sign-out (fix-r16 item 3): the Sign Out target of the pages that carry no Clerk (the marketing and Learn headers'
// account menu, the phone menu, the activating page). The (auth) group's AppProviders load Clerk here, and the page
// runs the one sign-out (lib/auth/sign-out.ts signOutEverywhere, then "/"). Public at the edge (route-classes/p11.ts):
// a signed-out visitor simply goes home.
import type { Metadata } from "next";
import { createMetadata } from "@/lib/seo";
import { SignOutScreen } from "./SignOutScreen";

export const metadata: Metadata = createMetadata({
  title: "Sign Out",
  description: "Sign out of your ReplayChess account.",
  path: "/sign-out",
  noIndex: true,
});

export default function SignOutPage() {
  return <SignOutScreen />;
}
