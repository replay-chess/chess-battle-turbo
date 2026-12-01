// /reset-password (phase-11 plan S14; owner WP-C). Query `email`, `redirect_url`. Only while the `auth-v3` switch is
// on (the prebuilt <SignIn> has its own reset step). A signed-in visitor sees a short panel instead of the form (no
// middleware redirect).
import type { Metadata } from "next";
import { SETTINGS_ACCOUNT } from "@/lib/p11/settings-adapter";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { resetAside } from "@/components/auth/aside-model";
import { closeHrefFor, prefillEmail, returnOf, type AuthSearchParams } from "@/components/auth/page-helpers";
import { ResetForm } from "@/components/auth/ResetForm";
import { authCustomFlows } from "@/lib/p11/auth-v3.server";
import { createMetadata } from "@/lib/seo";

export const dynamic = "force-dynamic";

export const metadata: Metadata = createMetadata({
  title: "Reset Password",
  description: "Reset your ReplayChess password.",
  path: "/reset-password",
  noIndex: true,
});

export default async function ResetPasswordPage({ searchParams }: { searchParams: AuthSearchParams }) {
  if (!(await authCustomFlows())) notFound();
  const sp = await searchParams;
  const { returnPath } = await returnOf(sp);
  const { auth } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  return (
    <AuthShell aside={resetAside()} closeHref={closeHrefFor(returnPath)}>
      {userId ? (
        <div className="auth-form" data-testid="reset-signed-in">
          <h1 className="auth-h1">Reset Password</h1>
          {SETTINGS_ACCOUNT.available ? (
            <p className="m-0 text-cb-text-soft">
              You&apos;re signed in. Change your password in{" "}
              <Link href={SETTINGS_ACCOUNT.href} className="text-cb-text underline" prefetch={false}>
                Settings · Account
              </Link>
              .
            </p>
          ) : (
            // P10's Settings · Account is not in this base (lib/p11/settings-adapter.ts): today's way to reset.
            <p className="m-0 text-cb-text-soft">
              You&apos;re signed in. To reset your password, sign out, then choose Forgot password on the sign-in page.
            </p>
          )}
        </div>
      ) : (
        <ResetForm returnPath={returnPath} initialEmail={prefillEmail(sp.email)} />
      )}
    </AuthShell>
  );
}
