// `/contact` with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan S9; board V3Contact). A variant point: compiled in place of
// ./ContactPage.p11-off.tsx by config/build/p11.mjs. Static page; the form posts to `POST /api/contact` (A3), which
// stores the message (support_requests) before any email goes out ("nothing was lost", D9).
import { ContactView } from "./_components/ContactView";

export function ContactPage() {
  return <ContactView />;
}
