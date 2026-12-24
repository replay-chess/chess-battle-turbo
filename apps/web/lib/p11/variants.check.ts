// Compile-time check of the Phase 11 variant points (interface check R0.3; config/build/p11.mjs `p11Webpack`).
// Each `*.<tag>-off.tsx` is what the code imports (and what TypeScript checks at the import sites); a build with the
// tag's switch on compiles its `*.<tag>-on.tsx` sibling instead (`p11` PUBLIC_V3, `pwa` PWA_V3, `consent` CONSENT_BAR). The two must export the same names with
// compatible types, both ways, or an on-build would compile code that type-checked only against the off file.
// `pnpm --filter web check-types` compiles this file; lib/p11/switches.test.ts checks every pair is listed here.
import type * as RootOff from "@/app/_p11/root.p11-off";
import type * as RootOn from "@/app/_p11/root.p11-on";
import type * as MarketingOff from "@/app/_p11/marketing.p11-off";
import type * as MarketingOn from "@/app/_p11/marketing.p11-on";
import type * as TmrOff from "@/app/(system)/too-many-requests/TooManyRequestsFrame.p11-off";
import type * as TmrOn from "@/app/(system)/too-many-requests/TooManyRequestsFrame.p11-on";
import type * as ProvidersOff from "@/components/providers/AppProviders.p11-off";
import type * as ProvidersOn from "@/components/providers/AppProviders.p11-on";
import type * as ConsentOff from "@/components/consent/ConsentMount.consent-off";
import type * as ConsentOn from "@/components/consent/ConsentMount.consent-on";
import type * as AnalyticsBootOff from "@/lib/analytics/analytics-boot.consent-off";
import type * as AnalyticsBootOn from "@/lib/analytics/analytics-boot.consent-on";
import type * as PwaOff from "@/app/_p11/app-pwa.pwa-off";
import type * as PwaOn from "@/app/_p11/app-pwa.pwa-on";
import type * as LandingOff from "@/app/(marketing)/_landing/LandingPage.p11-off";
import type * as LandingOn from "@/app/(marketing)/_landing/LandingPage.p11-on";
import type * as PricingOff from "@/app/(marketing)/pricing/_components/PricingPage.p11-off";
import type * as PricingOn from "@/app/(marketing)/pricing/_components/PricingPage.p11-on";
// WP-H (install prompt)
import type * as AccountInstallOff from "@/components/shell/AccountInstall.pwa-off";
import type * as AccountInstallOn from "@/components/shell/AccountInstall.pwa-on";
// WP-B (content, contact, legal, blog)
import type * as AboutOff from "@/app/(marketing)/about/AboutPage.p11-off";
import type * as ChromeOff from "@/components/marketing/PublicPageChrome.p11-off";
import type * as ChromeOn from "@/components/marketing/PublicPageChrome.p11-on";
import type * as AboutOn from "@/app/(marketing)/about/AboutPage.p11-on";
import type * as HelpOff from "@/app/(marketing)/help/HelpPage.p11-off";
import type * as HelpOn from "@/app/(marketing)/help/HelpPage.p11-on";
import type * as ContactOff from "@/app/(marketing)/contact/ContactPage.p11-off";
import type * as ContactOn from "@/app/(marketing)/contact/ContactPage.p11-on";
import type * as TermsOff from "@/app/(marketing)/terms/TermsPage.p11-off";
import type * as TermsOn from "@/app/(marketing)/terms/TermsPage.p11-on";
import type * as DeleteAccountOff from "@/app/(marketing)/delete-account/DeleteAccountPage.p11-off";
import type * as DeleteAccountOn from "@/app/(marketing)/delete-account/DeleteAccountPage.p11-on";
import type * as PrivacyOff from "@/app/(marketing)/privacy/PrivacyPage.p11-off";
import type * as PrivacyOn from "@/app/(marketing)/privacy/PrivacyPage.p11-on";
import type * as CookiesOff from "@/app/(marketing)/cookies/CookiesPage.p11-off";
import type * as CookiesOn from "@/app/(marketing)/cookies/CookiesPage.p11-on";
import type * as PressOff from "@/app/(marketing)/press/PressPage.p11-off";
import type * as PressOn from "@/app/(marketing)/press/PressPage.p11-on";
import type * as CareersOff from "@/app/(marketing)/careers/CareersPage.p11-off";
import type * as CareersOn from "@/app/(marketing)/careers/CareersPage.p11-on";
import type * as CommunityOff from "@/app/(marketing)/community/CommunityPage.p11-off";
import type * as CommunityOn from "@/app/(marketing)/community/CommunityPage.p11-on";
import type * as BlogIndexOff from "@/app/(marketing)/blog/BlogIndexPage.p11-off";
import type * as BlogIndexOn from "@/app/(marketing)/blog/BlogIndexPage.p11-on";
import type * as BlogCategoryOff from "@/app/(marketing)/blog/category/[category]/BlogCategoryPage.p11-off";
import type * as BlogCategoryOn from "@/app/(marketing)/blog/category/[category]/BlogCategoryPage.p11-on";
import type * as BlogPostOff from "@/app/(marketing)/blog/[slug]/BlogPostPage.p11-off";
import type * as BlogPostOn from "@/app/(marketing)/blog/[slug]/BlogPostPage.p11-on";
import type * as MdxMapOff from "@/components/mdx/mdx-map.p11-off";
import type * as MdxMapOn from "@/components/mdx/mdx-map.p11-on";
// WP-D (errors and search)
import type * as NotFoundOff from "@/app/_p11/not-found.p11-off";
import type * as NotFoundOn from "@/app/_p11/not-found.p11-on";
import type * as RootErrorOff from "@/app/_p11/root-error.p11-off";
import type * as RootErrorOn from "@/app/_p11/root-error.p11-on";
import type * as GlobalErrorOff from "@/app/_p11/global-error.p11-off";
import type * as GlobalErrorOn from "@/app/_p11/global-error.p11-on";
import type * as AppErrorOff from "@/app/_p11/app-error.p11-off";
import type * as AppErrorOn from "@/app/_p11/app-error.p11-on";
import type * as MktErrorOff from "@/app/_p11/marketing-error.p11-off";
import type * as MktErrorOn from "@/app/_p11/marketing-error.p11-on";
import type * as AppNotFoundOff from "@/app/_p11/app-not-found.p11-off";
import type * as AppNotFoundOn from "@/app/_p11/app-not-found.p11-on";

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Exports<M> = { [K in keyof M]: M[K] };

/** The variant pairs, by the OFF file's path relative to apps/web (switches.test.ts reads these strings). */
export const VARIANT_PAIRS = [
  "app/_p11/root.p11-off.tsx",
  "app/_p11/marketing.p11-off.tsx",
  "app/(system)/too-many-requests/TooManyRequestsFrame.p11-off.tsx",
  "components/providers/AppProviders.p11-off.tsx",
  "components/consent/ConsentMount.consent-off.tsx",
  "lib/analytics/analytics-boot.consent-off.tsx",
  "app/_p11/app-pwa.pwa-off.tsx",
  "app/(marketing)/_landing/LandingPage.p11-off.tsx",
  "app/(marketing)/pricing/_components/PricingPage.p11-off.tsx",
  "components/shell/AccountInstall.pwa-off.tsx",
  "app/(marketing)/about/AboutPage.p11-off.tsx",
  "components/marketing/PublicPageChrome.p11-off.tsx",
  "app/(marketing)/help/HelpPage.p11-off.tsx",
  "app/(marketing)/contact/ContactPage.p11-off.tsx",
  "app/(marketing)/terms/TermsPage.p11-off.tsx",
  "app/(marketing)/delete-account/DeleteAccountPage.p11-off.tsx",
  "app/(marketing)/privacy/PrivacyPage.p11-off.tsx",
  "app/(marketing)/cookies/CookiesPage.p11-off.tsx",
  "app/(marketing)/press/PressPage.p11-off.tsx",
  "app/(marketing)/careers/CareersPage.p11-off.tsx",
  "app/(marketing)/community/CommunityPage.p11-off.tsx",
  "app/(marketing)/blog/BlogIndexPage.p11-off.tsx",
  "app/(marketing)/blog/category/[category]/BlogCategoryPage.p11-off.tsx",
  "app/(marketing)/blog/[slug]/BlogPostPage.p11-off.tsx",
  "components/mdx/mdx-map.p11-off.tsx",
  "app/_p11/not-found.p11-off.tsx",
  "app/_p11/root-error.p11-off.tsx",
  "app/_p11/global-error.p11-off.tsx",
  "app/_p11/app-error.p11-off.tsx",
  "app/_p11/marketing-error.p11-off.tsx",
  "app/_p11/app-not-found.p11-off.tsx",
] as const;

export const VARIANTS_MATCH: [
  Same<keyof typeof RootOff, keyof typeof RootOn>,
  Same<
    Exports<typeof RootOff>["RootDocument"],
    Exports<typeof RootOn>["RootDocument"]
  >,
  Same<keyof typeof MarketingOff, keyof typeof MarketingOn>,
  Same<
    typeof MarketingOff.MarketingLayoutBody,
    typeof MarketingOn.MarketingLayoutBody
  >,
  Same<keyof typeof TmrOff, keyof typeof TmrOn>,
  Same<typeof TmrOff.TooManyRequestsFrame, typeof TmrOn.TooManyRequestsFrame>,
  Same<keyof typeof ProvidersOff, keyof typeof ProvidersOn>,
  Same<typeof ProvidersOff.AppProviders, typeof ProvidersOn.AppProviders>,
  Same<keyof typeof ConsentOff, keyof typeof ConsentOn>,
  Same<
    Parameters<typeof ConsentOff.ConsentMount>,
    Parameters<typeof ConsentOn.ConsentMount>
  >,
  Same<keyof typeof AnalyticsBootOff, keyof typeof AnalyticsBootOn>,
  Same<
    typeof AnalyticsBootOff.bootAnalytics,
    typeof AnalyticsBootOn.bootAnalytics
  >,
  Same<keyof typeof PwaOff, keyof typeof PwaOn>,
  Same<
    Parameters<typeof PwaOff.AppPwaRoots>,
    Parameters<typeof PwaOn.AppPwaRoots>
  >,
  Same<keyof typeof LandingOff, keyof typeof LandingOn>,
  Same<
    Parameters<typeof LandingOff.LandingPage>,
    Parameters<typeof LandingOn.LandingPage>
  >,
  Same<keyof typeof PricingOff, keyof typeof PricingOn>,
  Same<
    Parameters<typeof PricingOff.PricingPage>,
    Parameters<typeof PricingOn.PricingPage>
  >,
  Same<keyof typeof AccountInstallOff, keyof typeof AccountInstallOn>,
  Same<
    typeof AccountInstallOff.useAccountInstall,
    typeof AccountInstallOn.useAccountInstall
  >,
  Same<keyof typeof ChromeOff, keyof typeof ChromeOn>,
  Same<
    Parameters<typeof ChromeOff.PublicPageChrome>,
    Parameters<typeof ChromeOn.PublicPageChrome>
  >,
  Same<typeof ChromeOff.CHROME_HEADER_TOP, typeof ChromeOn.CHROME_HEADER_TOP>,
  Same<keyof typeof AboutOff, keyof typeof AboutOn>,
  Same<
    Parameters<typeof AboutOff.AboutPage>,
    Parameters<typeof AboutOn.AboutPage>
  >,
  Same<keyof typeof HelpOff, keyof typeof HelpOn>,
  Same<Parameters<typeof HelpOff.HelpPage>, Parameters<typeof HelpOn.HelpPage>>,
  Same<keyof typeof ContactOff, keyof typeof ContactOn>,
  Same<
    Parameters<typeof ContactOff.ContactPage>,
    Parameters<typeof ContactOn.ContactPage>
  >,
  Same<keyof typeof TermsOff, keyof typeof TermsOn>,
  Same<
    Parameters<typeof TermsOff.TermsPage>,
    Parameters<typeof TermsOn.TermsPage>
  >,
  Same<keyof typeof DeleteAccountOff, keyof typeof DeleteAccountOn>,
  Same<
    Parameters<typeof DeleteAccountOff.DeleteAccountPage>,
    Parameters<typeof DeleteAccountOn.DeleteAccountPage>
  >,
  Same<keyof typeof PrivacyOff, keyof typeof PrivacyOn>,
  Same<
    Parameters<typeof PrivacyOff.PrivacyPage>,
    Parameters<typeof PrivacyOn.PrivacyPage>
  >,
  Same<keyof typeof CookiesOff, keyof typeof CookiesOn>,
  Same<
    Parameters<typeof CookiesOff.CookiesPage>,
    Parameters<typeof CookiesOn.CookiesPage>
  >,
  Same<keyof typeof PressOff, keyof typeof PressOn>,
  Same<
    Parameters<typeof PressOff.PressPage>,
    Parameters<typeof PressOn.PressPage>
  >,
  Same<keyof typeof CareersOff, keyof typeof CareersOn>,
  Same<
    Parameters<typeof CareersOff.CareersPage>,
    Parameters<typeof CareersOn.CareersPage>
  >,
  Same<keyof typeof CommunityOff, keyof typeof CommunityOn>,
  Same<
    Parameters<typeof CommunityOff.CommunityPage>,
    Parameters<typeof CommunityOn.CommunityPage>
  >,
  Same<keyof typeof BlogIndexOff, keyof typeof BlogIndexOn>,
  Same<
    Parameters<typeof BlogIndexOff.BlogIndexPage>,
    Parameters<typeof BlogIndexOn.BlogIndexPage>
  >,
  Same<keyof typeof BlogCategoryOff, keyof typeof BlogCategoryOn>,
  Same<
    Parameters<typeof BlogCategoryOff.BlogCategoryPage>,
    Parameters<typeof BlogCategoryOn.BlogCategoryPage>
  >,
  Same<keyof typeof BlogPostOff, keyof typeof BlogPostOn>,
  Same<
    Parameters<typeof BlogPostOff.BlogPostPage>,
    Parameters<typeof BlogPostOn.BlogPostPage>
  >,
  Same<keyof typeof MdxMapOff, keyof typeof MdxMapOn>,
  Same<
    Parameters<typeof MdxMapOff.useMDXComponents>,
    Parameters<typeof MdxMapOn.useMDXComponents>
  >,
  Same<keyof typeof NotFoundOff, keyof typeof NotFoundOn>,
  Same<
    Parameters<typeof NotFoundOff.NotFoundPage>,
    Parameters<typeof NotFoundOn.NotFoundPage>
  >,
  Same<keyof typeof RootErrorOff, keyof typeof RootErrorOn>,
  Same<
    Parameters<typeof RootErrorOff.RootErrorPage>,
    Parameters<typeof RootErrorOn.RootErrorPage>
  >,
  Same<keyof typeof GlobalErrorOff, keyof typeof GlobalErrorOn>,
  Same<
    Parameters<typeof GlobalErrorOff.GlobalErrorPage>,
    Parameters<typeof GlobalErrorOn.GlobalErrorPage>
  >,
  Same<keyof typeof AppErrorOff, keyof typeof AppErrorOn>,
  Same<
    Parameters<typeof AppErrorOff.AppGroupError>,
    Parameters<typeof AppErrorOn.AppGroupError>
  >,
  Same<keyof typeof MktErrorOff, keyof typeof MktErrorOn>,
  Same<
    Parameters<typeof MktErrorOff.MarketingGroupError>,
    Parameters<typeof MktErrorOn.MarketingGroupError>
  >,
  Same<keyof typeof AppNotFoundOff, keyof typeof AppNotFoundOn>,
  Same<
    Parameters<typeof AppNotFoundOff.AppNotFound>,
    Parameters<typeof AppNotFoundOn.AppNotFound>
  >,
  Same<
    Parameters<typeof MktErrorOff.AuthGroupError>,
    Parameters<typeof MktErrorOn.AuthGroupError>
  >,
  Same<typeof NotFoundOff.notFoundMetadata, typeof NotFoundOn.notFoundMetadata>,
] = [
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
  true,
];
