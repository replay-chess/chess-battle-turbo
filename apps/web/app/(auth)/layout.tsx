// The (auth) route group (phase-11 plan D1, D2, D4, §4 S11–S15; owner of the shell WP-C): sign-in today; sign-up,
// verify, reset password and the SSO callback come with WP-C. URLs are unchanged.
//
// Clerk and TanStack Query: AppProviders (D2). With NEXT_PUBLIC_PUBLIC_V3 off it renders its children only and the
// root's providers serve the page exactly as today. Each page renders the AuthShell itself (its aside differs: return
// target, sign-up pitch, reset), and every auth form tells the service worker `SET_USER null` on mount
// (components/auth/hooks.ts useNoSwUser) and after setActive (lib/auth/clerk-flows.ts).
import { AppProviders } from "@/components/providers/AppProviders";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return <AppProviders>{children}</AppProviders>;
}
