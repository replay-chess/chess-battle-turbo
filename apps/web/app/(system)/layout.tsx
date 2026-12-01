// The (system) route group (phase-11 plan D1, D5): /too-many-requests today; /offline (WP-E) and /maintenance (WP-F).
// Static: no Clerk, no TanStack Query, no session read, no app shell (these pages must render when the app cannot).
// URLs are unchanged.
//
// NEXT_PUBLIC_PUBLIC_V3 off: children only (today's /too-many-requests). On: a plain full-height frame on the site
// background; each page draws its own chrome (the compact marketing header and footer, or the boards' system frame).
import { Fragment } from "react";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { SEGMENT_SLOT_KEY } from "@/lib/react/segment-slot";

export default function SystemLayout({ children }: { children: React.ReactNode }) {
  if (!PUBLIC_V3) return <>{children}</>;
  return (
    <div data-rc-system="" className="flex min-h-dvh flex-col bg-cb-bg font-sans text-cb-text">
      {/* Keyed Fragment, not a bare {children} under the div: lib/react/segment-slot.ts (FIX-1, #418). */}
      <Fragment key={SEGMENT_SLOT_KEY}>{children}</Fragment>
    </div>
  );
}
