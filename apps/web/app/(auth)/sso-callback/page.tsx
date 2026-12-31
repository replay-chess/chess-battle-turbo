// /sso-callback (phase-11 plan S15; owner WP-C). No board: a centred "Signing you in…" while Clerk completes the
// OAuth redirect started by the custom flows. Reachable while the `auth-v3` switch or NEXT_PUBLIC_PUBLIC_V3 is on (a
// redirect started before the switch flipped still lands); 404 on the unchanged site.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { returnOf, type AuthSearchParams } from "@/components/auth/page-helpers";
import { SsoCallback } from "@/components/auth/SsoCallback";
import { authCustomFlows } from "@/lib/p11/auth-v3.server";
import { PUBLIC_V3 } from "@/lib/p11/switches";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Signing In", robots: { index: false, follow: false } };

export default async function SsoCallbackPage({ searchParams }: { searchParams: AuthSearchParams }) {
  if (!PUBLIC_V3 && !(await authCustomFlows())) notFound();
  const { returnPath } = await returnOf(await searchParams);
  return <SsoCallback returnPath={returnPath} />;
}
