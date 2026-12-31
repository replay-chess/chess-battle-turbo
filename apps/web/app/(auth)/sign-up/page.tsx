// /sign-up (phase-11 plan S12, §7.4 step 4, D4; owner WP-C). Query: `plan`, `source`, `redirect_url`, `email` (+
// `change=1` from "Use a different email", `verify=missing` from a verify page opened with no sign-up). By the runtime
// `auth-v3` switch: the custom flow (SignUpForm) or Clerk's prebuilt <SignUp> in the same AuthShell. There was no
// /sign-up page before Phase 11: with NEXT_PUBLIC_PUBLIC_V3 and `auth-v3` both off it stays a 404 (unchanged site).
import { notFound } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { ReturnBanner } from "@/components/auth/AuthBanner";
import { signUpAside } from "@/components/auth/aside-model";
import { closeHrefFor, firstTouchOfRequest, one, prefillEmail, returnOf, signUpPriceLine, type AuthSearchParams } from "@/components/auth/page-helpers";
import { PrebuiltSignUp } from "@/components/auth/PrebuiltAuth";
import { SignUpForm } from "@/components/auth/SignUpForm";
import { signupMetadata, signupSourceKind } from "@/lib/auth/signup-source";
import { returnBannerParts } from "@/lib/navigation/return-to";
import { authCustomFlows } from "@/lib/p11/auth-v3.server";
import { PUBLIC_V3 } from "@/lib/p11/switches";

export const dynamic = "force-dynamic";

export default async function SignUpPage({ searchParams }: { searchParams: AuthSearchParams }) {
  const custom = await authCustomFlows();
  if (!custom && !PUBLIC_V3) notFound();
  const sp = await searchParams;
  const { returnPath, target } = await returnOf(sp);
  const shell = { aside: signUpAside(target), closeHref: closeHrefFor(returnPath) };
  // fix-r28: the attribution rides in Clerk `unsafeMetadata` for both forms (the prebuilt one sent none, so
  // `account_created.signup_source` was always `none`); first-touch values only from the consent-gated `rc_ft` cookie.
  const metadata = signupMetadata(one(sp.source), one(sp.plan), await firstTouchOfRequest());
  if (!custom) {
    return (
      <AuthShell {...shell}>
        <PrebuiltSignUp
          returnPath={returnPath}
          banner={target ? <ReturnBanner {...returnBannerParts(target)} /> : null}
          viewed={{ source: signupSourceKind(metadata.signupSource), plan: metadata.planIntent ?? "none" }}
          metadata={metadata}
        />
      </AuthShell>
    );
  }
  return (
    <AuthShell {...shell}>
      <SignUpForm
        returnPath={returnPath}
        metadata={metadata}
        initialEmail={prefillEmail(sp.email)}
        priceLine={signUpPriceLine()}
        changeEmail={one(sp.change) === "1"}
        verifyMissing={one(sp.verify) === "missing"}
      />
    </AuthShell>
  );
}
