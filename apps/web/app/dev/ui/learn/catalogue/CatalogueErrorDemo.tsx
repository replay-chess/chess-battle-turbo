"use client";

// S1 `error` on the demo route: the route's own error.tsx with a volume failure, and a Try Again that reloads the demo.
import LegendPositionsError from "@/app/(marketing)/(learn)/legends/positions/error";

const FAILURE = Object.assign(new Error("positions volume unavailable (demo)"), { digest: "learn-demo" });

export function CatalogueErrorDemo() {
  return (
    <div data-testid="learn-demo" data-demo-state="error" style={{ display: "contents" }}>
      <LegendPositionsError error={FAILURE} reset={() => window.location.reload()} />
    </div>
  );
}
