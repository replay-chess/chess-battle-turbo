// /too-many-requests (plan §4.8; V3RateLimited `page`): where a rate-limited document request lands (Vercel Firewall
// rule, or the middleware edge limiter with EDGE_DOC_LIMIT=on) and the direct-visit form
// `/too-many-requests?retry=<sec>&from=<path>`. Public, static, marketing chrome, noindex. In the (system) group (P11).
import type { Metadata } from "next";
import { TooManyRequestsClient } from "./TooManyRequestsClient";
// Phase 11 variant point (interface check R0.3): today's Navbar/Footer frame, or the v3 static chrome when
// NEXT_PUBLIC_PUBLIC_V3=on (config/build/p11.mjs compiles ./TooManyRequestsFrame.p11-on.tsx instead).
import { TooManyRequestsFrame } from "./TooManyRequestsFrame.p11-off";

export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Too Many Requests",
  robots: { index: false, follow: false },
};

export default function TooManyRequestsPage() {
  return (
    <TooManyRequestsFrame>
      {/* The query is read on the client (the page is static): the HTML is the default 0:30 state. No Suspense
          boundary, so nothing streams as a hidden segment waiting for a frame to be revealed. */}
      <TooManyRequestsClient />
    </TooManyRequestsFrame>
  );
}
