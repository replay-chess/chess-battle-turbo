// /dev/ui/p11/verify?state=<s> (phase-11 plan S13, §12.3 p11-states): V3VerifyEmail in each board state (default,
// verifying, wrong_code, expired, resend_cooldown), with no Clerk call. P/IP reuse the shell with no board.
// `?live=1`: the real step against the Clerk development instance (after the gallery's live sign-up) whatever the
// `auth-v3` switch says; with no sign-up in progress it goes back to the gallery's live sign-up.
import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { signUpAside } from "@/components/auth/aside-model";
import { pickDemoState } from "@/components/auth/demo-fixtures";
import { one, returnOf } from "@/components/auth/page-helpers";
import { VERIFY_STATES } from "@/components/auth/states";
import { VerifyForm } from "@/components/auth/VerifyForm";

export const metadata: Metadata = { title: "Verify Email Demo", robots: { index: false, follow: false } };

export default async function VerifyDemoPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  if (one(sp.live) === "1") {
    const { returnPath } = await returnOf(sp);
    return (
      <AuthShell aside={signUpAside(null, { card: false })} closeHref="/" data-testid="auth-live">
        <VerifyForm returnPath={returnPath} signUpPath="/dev/ui/p11/sign-up?live=1" />
      </AuthShell>
    );
  }
  const state = pickDemoState(VERIFY_STATES, sp);
  return (
    <AuthShell aside={signUpAside(null, { card: false })} closeHref="/" data-testid="auth-demo">
      <VerifyForm key={state} returnPath={null} demo={{ state }} />
    </AuthShell>
  );
}
