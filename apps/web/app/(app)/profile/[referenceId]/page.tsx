// `/profile/{referenceId}` (phase-10 plan §3.1): with `account-v3` on for the viewer the route's layout answers a 308 to
// `/@{username}` (v3-redirect.ts; an account without a handle yet keeps this page); with the flag off it is today's
// legacy client page, unchanged (LegacyProfilePage.tsx; the layout keeps the metadata). The legacy parts are deleted
// after the parity check (WP6's checklist).
import { LegacyProfilePage } from "./LegacyProfilePage";

type Params = Promise<{ referenceId: string }>;

export default function ProfileByRefPage({ params }: { params: Params }) {
  return <LegacyProfilePage params={params} />;
}
