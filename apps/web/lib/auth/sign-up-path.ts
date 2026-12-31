// Where a signed-out visitor creates an account (phase-08 plan §1.2 step 3 and the visitor table; phase-11 plan S12).
// Client-safe: no Clerk, no request.
//
// `/sign-up` is Phase 11's page. It exists when the build has NEXT_PUBLIC_PUBLIC_V3 on (the custom flow, or Clerk's
// prebuilt <SignUp> under the runtime `auth-v3` switch); with the switch off it is a 404 (app/(auth)/sign-up/page.tsx),
// so those builds keep Clerk's `/sign-in` page, which offers sign-up. The runtime `auth-v3` switch alone cannot be read
// on the client, and `/sign-in` is the safe target without the build switch.
import { PUBLIC_V3 } from "@/lib/p11/switches";

/** The account-creation page for a build with or without the v3 public site. */
export function signUpPathFor(publicV3: boolean): "/sign-up" | "/sign-in" {
  return publicV3 ? "/sign-up" : "/sign-in";
}

/** This build's account-creation page (written as a literal choice so the build folds it to one string). */
export const SIGN_UP_PATH: "/sign-up" | "/sign-in" = PUBLIC_V3 ? "/sign-up" : "/sign-in";

