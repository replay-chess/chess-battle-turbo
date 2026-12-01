"use client";

// The (app) group's 404 with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan §4 S16 "Routes": `notFound()` from any (app) page
// renders inside the real shell; boards V3Error404 `signed_in`, V3iPhoneError404, V3iPadPError404). Owner WP-D. The body
// (components/system/AppNotFoundBody.tsx: the member's search, the iPad "pick up" block, the marketing chrome for the
// group's signed-out public pages) loads when the 404 renders, not with every page of the group: a not-found boundary
// is part of each route's first load. Server-rendered with the 404 response all the same.
// Variant point: compiled in place of ./app-not-found.p11-off.tsx (config/build/p11.mjs).
import dynamic from "next/dynamic";

const AppNotFoundBody = dynamic(() => import("@/components/system/AppNotFoundBody").then((m) => m.AppNotFoundBody));

export function AppNotFound() {
  return <AppNotFoundBody />;
}
