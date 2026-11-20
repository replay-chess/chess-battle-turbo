// /sign-in/<step> (phase-11 plan S11 "Route", D4): Clerk's prebuilt <SignIn routing="path" path="/sign-in"> for the
// steps the custom flow hands over (`factor-one`, `factor-two`, Clerk's own `sso-callback`), inside the AuthShell; with
// NEXT_PUBLIC_PUBLIC_V3 and `auth-v3` both off, today's page (the former optional catch-all) unchanged.
import { AuthShell } from "@/components/auth/AuthShell";
import { signInAside } from "@/components/auth/aside-model";
import { closeHrefFor, returnOf, type AuthSearchParams } from "@/components/auth/page-helpers";
import { PrebuiltSignIn } from "@/components/auth/PrebuiltAuth";
import { authCustomFlows } from "@/lib/p11/auth-v3.server";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { LegacySignInPage } from "../LegacySignInPage";

export const dynamic = "force-dynamic";

export default async function SignInStepPage({ searchParams }: { searchParams: AuthSearchParams }) {
  if (!PUBLIC_V3 && !(await authCustomFlows())) return <LegacySignInPage />;
  const { returnPath, target } = await returnOf(await searchParams);
  return (
    <AuthShell aside={signInAside(target)} closeHref={closeHrefFor(returnPath)}>
      <PrebuiltSignIn returnPath={returnPath} />
    </AuthShell>
  );
}
