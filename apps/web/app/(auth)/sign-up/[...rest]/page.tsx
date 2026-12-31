// /sign-up/<step> (phase-11 plan S12 "Route", D4): Clerk's prebuilt <SignUp routing="path" path="/sign-up"> for the
// steps of the prebuilt flow (`verify-email-address`, `continue`) inside the AuthShell. /sign-up/verify (the custom
// S13 page) is a static segment and wins over this catch-all. 404 while NEXT_PUBLIC_PUBLIC_V3 and `auth-v3` are off.
import { notFound } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { signUpAside } from "@/components/auth/aside-model";
import { closeHrefFor, firstTouchOfRequest, one, returnOf, type AuthSearchParams } from "@/components/auth/page-helpers";
import { signupMetadata } from "@/lib/auth/signup-source";
import { PrebuiltSignUp } from "@/components/auth/PrebuiltAuth";
import { authCustomFlows } from "@/lib/p11/auth-v3.server";
import { PUBLIC_V3 } from "@/lib/p11/switches";

export const dynamic = "force-dynamic";

export default async function SignUpStepPage({ searchParams }: { searchParams: AuthSearchParams }) {
  if (!PUBLIC_V3 && !(await authCustomFlows())) notFound();
  const sp = await searchParams;
  const { returnPath, target } = await returnOf(sp);
  // fix-r28: a sub-step that creates the user (an OAuth `continue`) carries the same attribution as the first step.
  const metadata = signupMetadata(one(sp.source), one(sp.plan), await firstTouchOfRequest());
  return (
    <AuthShell aside={signUpAside(target)} closeHref={closeHrefFor(returnPath)}>
      <PrebuiltSignUp returnPath={returnPath} metadata={metadata} />
    </AuthShell>
  );
}
