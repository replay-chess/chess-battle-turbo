// AppProviders (phase-11 plan D2, §5.1 "Provider split"). Owner WP0-SHELL.
//
// The Clerk and TanStack Query providers of the layouts that need them: `(app)`, `(auth)`, onboarding, checkout, admin,
// dev, `(marketing)/pricing`, and the legacy public pages (LegacyPublicPage). A variant point (interface check R0.3):
// - NEXT_PUBLIC_PUBLIC_V3 off: ./AppProviders.p11-off.tsx, children only (the root keeps today's providers);
// - on: ./AppProviders.p11-on.tsx, ClerkScope > Providers(SessionWatcher) > UserSync, PostHogIdentify, OverlayHost,
//   TooltipProvider (the root no longer has them).
// config/build/p11.mjs swaps the module at build time; lib/p11/variants.check.ts keeps both exports identical.
export { AppProviders } from "./AppProviders.p11-off";
