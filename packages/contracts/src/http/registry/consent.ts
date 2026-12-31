// Phase 11 consent endpoints (phase-11 plan §7.1 A4 / A4g, §7.3 A4; D7, D8). Handler: app/api/consent/route.ts
// (WP-G), logic in lib/data/consent.server.ts.
import { CONSENT_MAX_BODY_BYTES, ConsentRequest, ConsentResponse } from "../consent";
import { defineEndpoint } from "../endpoint";

export const consentEndpoints = {
  /**
   * A4. Writes the proof row (signed in always; signed out only when a category is on) and sets `rc_consent`
   * (`v1:<a>:<r>:<m>:<unixSec>:<anonId>`, Max-Age one year, SameSite=Lax, Secure, readable by the client).
   */
  put: defineEndpoint({
    id: "consent.put",
    method: "PUT",
    path: "/api/consent",
    auth: "optional",
    class: "W1",
    cache: "no-store",
    rateLimit: { bucket: "consent-burst", limit: 10, windowSec: 60, by: "ip", store: "burst" },
    body: ConsentRequest,
    response: ConsentResponse,
    maxBodyBytes: CONSENT_MAX_BODY_BYTES,
    summary: "Records a cookie-consent choice and sets the rc_consent cookie",
  }),
  /** A4g. Signed out → `{ consent: null }` with no DB work; signed in → the stored choice (one PK read). */
  get: defineEndpoint({
    id: "consent.get",
    method: "GET",
    path: "/api/consent",
    auth: "optional",
    class: "R1",
    cache: "no-store",
    response: ConsentResponse,
    summary: "The signed-in user's stored consent choice (for a new device without the cookie)",
  }),
} as const;
