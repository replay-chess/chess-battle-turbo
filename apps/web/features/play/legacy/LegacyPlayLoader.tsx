"use client";
// Loads the pre-P9 `/play` page on demand (phase-09 plan §9.5 `/play` ≤ 230 kB): the route renders it only while
// `play-hub-v3` is off for the viewer, so its client code (motion, the old board, the engine intent, the data store,
// the marketing Navbar) stays out of the v3 hub's first load. Rendered on the server as before, so the page a member
// with the flag off gets is unchanged.
import dynamic from "next/dynamic";

const LegacyPlayPage = dynamic(() => import("./LegacyPlayPage").then((m) => m.LegacyPlayPage), {
  loading: () => (
    <div className="flex min-h-screen items-center justify-center bg-cb-bg" aria-busy="true">
      <div className="size-12 animate-spin rounded-full border-2 border-cb-border-strong border-t-cb-text" />
    </div>
  ),
});

export function LegacyPlayLoader() {
  return <LegacyPlayPage />;
}
