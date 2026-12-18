"use client";
// Loads the pre-P12 `/tournaments` page on demand (phase-12 plan §9.5 `/tournaments` ≤ 25 kB route JS; interface check
// D-A): the route renders it only while `tournaments-v3` is off for the viewer, so its client code (motion, the
// marketing Navbar, the legacy fetches) stays out of the v3 list's first load. Rendered on the server as before, so the
// page a viewer with the flag off gets is unchanged. The file it loads is today's page, moved unchanged (P9's
// LegacyPlayLoader pattern); it goes with the P12 deletion PR.
import dynamic from "next/dynamic";

const LegacyTournamentsPage = dynamic(() => import("./LegacyTournamentsPage"), {
  loading: () => <LegacyTournamentsSpinner />,
});

/** The legacy page's own loading look (its `isLoading` branch), also the route's loading.tsx while the flag is off. */
export function LegacyTournamentsSpinner() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-cb-bg" aria-busy="true">
      <div className="size-6 animate-spin rounded-full border-2 border-cb-border-strong border-t-cb-text" />
    </div>
  );
}

export function LegacyTournamentsLoader() {
  return <LegacyTournamentsPage />;
}
