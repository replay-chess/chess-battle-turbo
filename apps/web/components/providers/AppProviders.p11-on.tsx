// AppProviders, NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan D2, §5.1 "Provider split"; interface check §1 "QueryProvider").
// Server component. Owner WP0-SHELL.
//
// With NEXT_PUBLIC_PUBLIC_V3 on, Clerk and TanStack Query leave the root layout: the layouts that need them mount this
// instead (`(app)`, `(auth)`, onboarding, checkout, admin, dev, `(marketing)/pricing`, and every legacy public page
// through LegacyPublicPage until its v3 page replaces it). Signed-out marketing pages then load no clerk-js and no
// TanStack Query. Tree: ClerkScope > Providers (QueryClientProvider, NavigationBridge, SessionWatcher) > UserSync,
// PostHogIdentify, SignInCompletion (auth_signin_completed after a Clerk step), OverlayHost, TooltipProvider > children.
//
// Variant point (interface check R0.3): this file is compiled in place of ./AppProviders.p11-off.tsx (children only)
// when NEXT_PUBLIC_PUBLIC_V3=on (config/build/p11.mjs), so a build with the switch off never compiles these imports.
import { PostHogIdentify } from "@/app/components/PostHogIdentify";
import { UserSync } from "@/app/components/UserSync";
import { Providers } from "@/app/providers";
import { ClerkScope } from "@/components/auth/ClerkScope";
import { SignInCompletion } from "@/components/auth/SignInCompletion";
import { OverlayHost } from "@/components/system/OverlayHost";
import { SessionWatcher } from "@/components/system/SessionWatcher";
import { TooltipProvider } from "@/components/ui/tooltip";

export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <ClerkScope>
      {/* The tab's QueryClient (a module singleton, so a move between two provider layouts keeps the cache). */}
      <Providers sessionWatcher={<SessionWatcher />}>
        <UserSync />
        <PostHogIdentify />
        <SignInCompletion />
        <OverlayHost />
        <TooltipProvider>{children}</TooltipProvider>
      </Providers>
    </ClerkScope>
  );
}
