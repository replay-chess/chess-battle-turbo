// /dev/ui/p11/reset?state=<s> (phase-11 plan S14, §12.3 p11-states): V3ResetPassword in each board state (default,
// sending, unknown_email, sent, saving, done), with no Clerk call. `?live=1[&email=…]`: the real form against the
// Clerk development instance whatever the `auth-v3` switch says.
import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { resetAside } from "@/components/auth/aside-model";
import { pickDemoState } from "@/components/auth/demo-fixtures";
import { one, prefillEmail, returnOf } from "@/components/auth/page-helpers";
import { ResetForm } from "@/components/auth/ResetForm";
import { RESET_STATES } from "@/components/auth/states";

export const metadata: Metadata = { title: "Reset Password Demo", robots: { index: false, follow: false } };

export default async function ResetDemoPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  if (one(sp.live) === "1") {
    const { returnPath } = await returnOf(sp);
    return (
      <AuthShell aside={resetAside()} closeHref="/" data-testid="auth-live">
        <ResetForm returnPath={returnPath} initialEmail={prefillEmail(sp.email)} />
      </AuthShell>
    );
  }
  const state = pickDemoState(RESET_STATES, sp);
  return (
    <AuthShell aside={resetAside()} closeHref="/" data-testid="auth-demo">
      <ResetForm key={state} returnPath={null} initialEmail="" demo={{ state }} />
    </AuthShell>
  );
}
