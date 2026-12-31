// `/pricing` with NEXT_PUBLIC_PUBLIC_V3 OFF (the default; phase-11 interface check R0.1, R0.2): today's pricing page,
// unchanged (it reads the query string on the server and renders PricingContent), in LegacyPublicPage. A variant point
// (R0.3): an on-build compiles ./PricingPage.p11-on.tsx instead. Deleted with PricingContent in the post-flip cleanup.
import { LegacyPublicPage } from "@/components/marketing/LegacyPublicPage";
import { PricingContent } from "../PricingContent";

/**
 * The query string decides which state the page opens in (checkout return,
 * paywall landing, preselected plan). Reading it here, on the server, keeps
 * the hero, pricing card and FAQ in the HTML for crawlers; a client-side
 * `useSearchParams()` at the page root would bail the whole tree out to
 * client rendering and ship an empty document.
 */
export type PricingPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function first(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

async function LegacyPricingPage({ searchParams }: PricingPageProps) {
  const params = await searchParams;
  return (
    <PricingContent
      checkout={first(params.checkout)}
      status={first(params.status)}
      reason={first(params.reason)}
      redirectUrl={first(params.redirect_url)}
      plan={first(params.plan)}
      portal={first(params.portal)}
    />
  );
}

export function PricingPage(props: PricingPageProps) {
  return (
    <LegacyPublicPage providers={false}>
      <LegacyPricingPage {...props} />
    </LegacyPublicPage>
  );
}
