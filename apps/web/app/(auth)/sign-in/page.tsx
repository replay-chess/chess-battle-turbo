// /sign-in (phase-11 plan S11, §5.2, §5.3, §7.4 step 4, D4, D5; owner WP-C). A dynamic server shell: reads
// `redirect_url`, resolves the destination with resolveReturnTarget() (the cached catalogue loaders: 0 DB statements
// on a hit) and renders, by the runtime `auth-v3` switch (`getOps().flags.auth_custom_flows`, default false):
//   on   → the custom flow (SignInForm) in the AuthShell;
//   off  → Clerk's prebuilt <SignIn> in the same AuthShell with the same return banner (the kill-switch target),
//          or, while NEXT_PUBLIC_PUBLIC_V3 is off too, today's page unchanged (interface check R0.1).
// noindex: metadata (./layout.tsx) and the X-Robots-Tag header from next.config.js (config/build/p11.mjs).
import { AuthShell } from "@/components/auth/AuthShell";
import { ReturnBanner } from "@/components/auth/AuthBanner";
import { signInAside } from "@/components/auth/aside-model";
import { closeHrefFor, one, prefillEmail, returnOf, type AuthSearchParams } from "@/components/auth/page-helpers";
import { PrebuiltSignIn } from "@/components/auth/PrebuiltAuth";
import { SignInForm } from "@/components/auth/SignInForm";
import { returnBannerParts } from "@/lib/navigation/return-to";
import { authCustomFlows } from "@/lib/p11/auth-v3.server";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { LegacySignInPage } from "./LegacySignInPage";

export const dynamic = "force-dynamic";

export default async function SignInPage({ searchParams }: { searchParams: AuthSearchParams }) {
  const custom = await authCustomFlows();
  if (!custom && !PUBLIC_V3) return <LegacySignInPage />;
  const sp = await searchParams;
  const { returnPath, target } = await returnOf(sp);
  const shell = { aside: signInAside(target), closeHref: closeHrefFor(returnPath) };
  if (!custom) {
    return (
      <AuthShell {...shell}>
        <PrebuiltSignIn
          returnPath={returnPath}
          banner={target ? <ReturnBanner {...returnBannerParts(target)} /> : null}
          viewed={{ has_return_target: !!target, target_kind: target?.kind ?? "none" }}
        />
      </AuthShell>
    );
  }
  return (
    <AuthShell {...shell}>
      <SignInForm
        returnPath={returnPath}
        target={target}
        initialEmail={prefillEmail(sp.email)}
        oauthCancelled={one(sp.oauth) === "cancelled"}
      />
    </AuthShell>
  );
}
