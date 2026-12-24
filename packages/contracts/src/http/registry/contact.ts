// Phase 11 contact endpoint (phase-11 plan §7.1 A3, §7.3 A3; D9, D20). Handler: app/api/contact/route.ts (WP-B),
// logic in lib/support/contact.server.ts.
import { defineEndpoint } from "../endpoint";
import { CONTACT_MAX_BODY_BYTES, ContactRequest, ContactResponse } from "../contact";

export const contactEndpoints = {
  /**
   * A3. 202 `{ data: { reference } }`. `Idempotency-Key` required (P2's idempotency_keys, scope
   * `<viewer.ref | anon:ipHash16>:contact:<uuid>`). Burst 2 / 60 s by IP here; the durable hourly limits (5 per IP
   * hash, 3 per email) are counted from support_requests in the handler (429 `rate_limited` with retryAfterSec).
   * A signed-in user also has 5 an hour (counted by user id). BotID `isBot` → 403, except for a signed-in Bearer request
   * without a session cookie (the native apps, which cannot run the browser check). Exempt from the maintenance gate.
   */
  create: defineEndpoint({
    id: "contact.create",
    method: "POST",
    path: "/api/contact",
    auth: "optional",
    class: "W2",
    cache: "no-store",
    rateLimit: { bucket: "contact-burst", limit: 2, windowSec: 60, by: "ip", store: "burst" },
    body: ContactRequest,
    response: ContactResponse,
    status: 202,
    maxBodyBytes: CONTACT_MAX_BODY_BYTES,
    errors: ["forbidden", "idempotency_key_reused"],
    summary: "Stores a contact-form message and emails it to support (reference RC-…)",
  }),
} as const;
