"use client";

// The root error boundary with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan §4 S17 "Routes": `app/error.tsx`, errors thrown
// by a group layout itself; no shell). Owner WP-D. A group layout failed, so its chrome may be what failed: only a
// plain logo bar above the 500 body, which is the same as everywhere (boundary `root` in telemetry and Sentry).
// The dev page's `layout` error is rethrown so the global error page renders (lib/errors/dev-throw.ts).
//
// Variant point: compiled in place of ./root-error.p11-off.tsx (config/build/p11.mjs).
import Image from "next/image";
import Link from "next/link";
import dynamic from "next/dynamic";
import { ErrorFallback } from "@/components/system/ErrorFallback";

// The 500 body loads when a boundary renders, not with every page: error boundaries are part of each route's first
// load (the root one of every route's), and nothing of the error UI is needed until something fails.
// fix-r3: never nothing while the body loads (or when its request is lost): ErrorFallback is the first frame.
const RouteErrorScreen = dynamic(() => import("@/components/system/ErrorBody").then((m) => m.RouteErrorScreen), { loading: () => <ErrorFallback /> });
import { isDevLayoutThrow } from "@/lib/errors/dev-throw";

export function RootErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  if (isDevLayoutThrow(error)) throw error;
  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-cb-bg font-sans text-cb-text" data-testid="error-root">
      <header className="flex h-16 flex-none items-center border-b border-cb-border px-8 max-sm:h-11 max-sm:px-4 vh640:h-12">
        <Link href="/" prefetch={false} aria-label="ReplayChess home" className="flex min-h-11 items-center gap-2.5 text-cb-text no-underline">
          <Image src="/chess-logo-bnw.png" alt="" width={36} height={36} className="size-9 max-sm:size-7 vh640:size-7" />
          <span className="font-serif text-[1.375rem] leading-none max-sm:text-xl">ReplayChess</span>
        </Link>
      </header>
      <main className="flex min-h-0 flex-1 flex-col">
        <RouteErrorScreen error={error} reset={reset} boundary="root" homeHref="/" />
      </main>
    </div>
  );
}
