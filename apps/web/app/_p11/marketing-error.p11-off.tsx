"use client";

// The (marketing) and (auth) groups' error boundaries with NEXT_PUBLIC_PUBLIC_V3 OFF (phase-11 plan §4 S17; interface
// check R0.1). Owner WP-D. Today these groups have no boundary of their own and the root one ("Position Lost")
// renders: rethrowing hands the error to it, so the off build behaves exactly as before.
// Variant point: a build with NEXT_PUBLIC_PUBLIC_V3=on compiles ./marketing-error.p11-on.tsx instead.
export function MarketingGroupError({ error }: { error: Error & { digest?: string }; reset: () => void }): React.ReactNode {
  throw error;
}

export function AuthGroupError({ error }: { error: Error & { digest?: string }; reset: () => void }): React.ReactNode {
  throw error;
}
