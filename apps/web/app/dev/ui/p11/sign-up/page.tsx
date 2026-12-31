// /dev/ui/p11/sign-up?state=<s> (phase-11 plan S12, §12.3 p11-states): V3SignUp, V3iPhoneSignUp and V3iPadSignUp in
// each board state (default, loading, email_taken, weak_password, empty_fields, oauth_loading), with no Clerk call.
// `?live=1[&source=…&plan=…&email=…&verify=missing]`: the real custom form against the Clerk development instance
// whatever the `auth-v3` switch says; its success step is the gallery's live verify page.
import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { signUpAside } from "@/components/auth/aside-model";
import { pickDemoState } from "@/components/auth/demo-fixtures";
import { closeHrefFor, one, prefillEmail, returnOf, signUpPriceLine } from "@/components/auth/page-helpers";
import { SignUpForm } from "@/components/auth/SignUpForm";
import { SIGN_UP_STATES } from "@/components/auth/states";
import { signupMetadata } from "@/lib/auth/signup-source";

export const metadata: Metadata = { title: "Sign Up Demo", robots: { index: false, follow: false } };

export default async function SignUpDemoPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const live = one(sp.live) === "1";
  const state = pickDemoState(SIGN_UP_STATES, sp);
  const { returnPath, target } = live ? await returnOf(sp) : { returnPath: null, target: null };
  return (
    <AuthShell aside={signUpAside(target)} closeHref={closeHrefFor(returnPath)} data-testid={live ? "auth-live" : "auth-demo"}>
      <SignUpForm
        key={live ? "live" : state}
        returnPath={returnPath}
        metadata={live ? signupMetadata(one(sp.source), one(sp.plan)) : { signupSource: null, planIntent: null, v: 1 }}
        initialEmail={live ? prefillEmail(sp.email) : ""}
        priceLine={signUpPriceLine()}
        changeEmail={false}
        verifyMissing={live && one(sp.verify) === "missing"}
        demo={live ? undefined : { state }}
        verifyPath={live ? "/dev/ui/p11/verify?live=1" : undefined}
      />
    </AuthShell>
  );
}
