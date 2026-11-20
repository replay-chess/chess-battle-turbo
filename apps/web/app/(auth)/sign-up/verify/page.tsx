// /sign-up/verify (phase-11 plan S13; owner WP-C). The custom email-code step: only while the `auth-v3` switch is on
// (the prebuilt flow verifies at /sign-up/verify-email-address). The form itself sends a visitor with no sign-up in
// progress back to /sign-up.
import { notFound } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { signUpAside } from "@/components/auth/aside-model";
import { closeHrefFor, returnOf, type AuthSearchParams } from "@/components/auth/page-helpers";
import { VerifyForm } from "@/components/auth/VerifyForm";
import { authCustomFlows } from "@/lib/p11/auth-v3.server";

export const dynamic = "force-dynamic";

export default async function VerifyEmailPage({ searchParams }: { searchParams: AuthSearchParams }) {
  if (!(await authCustomFlows())) notFound();
  const { returnPath } = await returnOf(await searchParams);
  return (
    <AuthShell aside={signUpAside(null, { card: false })} closeHref={closeHrefFor(returnPath)}>
      <VerifyForm returnPath={returnPath} />
    </AuthShell>
  );
}
