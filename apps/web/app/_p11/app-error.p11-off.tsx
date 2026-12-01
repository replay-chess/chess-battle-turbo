"use client";

// The (app) group's error boundary with NEXT_PUBLIC_PUBLIC_V3 OFF (phase-11 plan §4 S17; interface check R0.1). Owner
// WP-D. Today the group has no boundary of its own and the root one ("Position Lost") renders: rethrowing hands the
// error to it, so the off build behaves exactly as before.
// Variant point: a build with NEXT_PUBLIC_PUBLIC_V3=on compiles ./app-error.p11-on.tsx instead (config/build/p11.mjs).
export function AppGroupError({ error }: { error: Error & { digest?: string }; reset: () => void }): React.ReactNode {
  throw error;
}
