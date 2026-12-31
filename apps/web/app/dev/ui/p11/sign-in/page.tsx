// /dev/ui/p11/sign-in?state=<s>[&returnNote=0] (phase-11 plan S11, §12.3 p11-states): V3SignIn, V3iPhoneSignIn and
// V3iPadSignIn in each board state (default, loading, wrong_password, unknown_email, rate_limited, oauth_loading),
// with no Clerk call. The viewport picks the desktop, iPad or phone layout. Fails closed outside dev/test.
// `?live=1[&redirect_url=…]`: the real custom flow against the Clerk development instance whatever the `auth-v3`
// switch says (a server started without OPS_OVERRIDE serves the prebuilt /sign-in); the page itself is the same
// SignInForm the /sign-in page renders.
import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { signInAside } from "@/components/auth/aside-model";
import { DEMO_RETURN_PATH, DEMO_TARGET, pickDemoState } from "@/components/auth/demo-fixtures";
import { closeHrefFor, one, prefillEmail, returnOf } from "@/components/auth/page-helpers";
import { SignInForm } from "@/components/auth/SignInForm";
import { SIGN_IN_STATES } from "@/components/auth/states";

export const metadata: Metadata = { title: "Sign In Demo", robots: { index: false, follow: false } };

export default async function SignInDemoPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  if (one(sp.live) === "1") {
    const { returnPath, target } = await returnOf(sp);
    return (
      <AuthShell aside={signInAside(target)} closeHref={closeHrefFor(returnPath)} data-testid="auth-live">
        <SignInForm returnPath={returnPath} target={target} initialEmail={prefillEmail(sp.email)} oauthCancelled={one(sp.oauth) === "cancelled"} />
      </AuthShell>
    );
  }
  const state = pickDemoState(SIGN_IN_STATES, sp);
  const returnNote = sp.returnNote !== "0";
  const target = returnNote ? DEMO_TARGET : null;
  return (
    <AuthShell aside={signInAside(target)} closeHref="/" data-testid="auth-demo">
      <SignInForm
        key={state}
        returnPath={returnNote ? DEMO_RETURN_PATH : null}
        target={target}
        initialEmail=""
        oauthCancelled={false}
        demo={{ state, returnNote }}
      />
    </AuthShell>
  );
}
