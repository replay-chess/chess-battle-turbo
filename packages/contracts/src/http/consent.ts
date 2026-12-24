// Cookie consent (phase-11 plan §7.1 A4 / A4g, §7.2, §7.3 A4, §8.5; D6, D7, D8). The `rc_consent` cookie is the client's
// source of truth; `PUT /api/consent` writes the proof row (consent_records) and, for a signed-in user, the stored
// choice; `GET /api/consent` returns the stored choice to a signed-in user on a new device (called only when the
// cookie is missing). Anonymous rejections are not stored (nothing to prove).
import { z } from "zod";

/** The policy version written to consent_records.version and the cookie. */
export const CONSENT_VERSION = "v1";
export const CONSENT_COOKIE = "rc_consent";
/** One year (plan §7.2). */
export const CONSENT_COOKIE_MAX_AGE_SEC = 31_536_000;
/** Body limit of PUT /api/consent. */
export const CONSENT_MAX_BODY_BYTES = 1024;

/** Where the choice was made: the web banner, a settings page, or the native apps (docs/native). */
export const ConsentSource = z.enum(["banner", "settings", "app"]);
export type ConsentSource = z.infer<typeof ConsentSource>;

export const ConsentMethod = z.enum(["accept_all", "reject", "save"]);
export type ConsentMethod = z.infer<typeof ConsentMethod>;

/** The anonymous id kept in the cookie for a signed-out visitor (16 URL-safe characters). */
export const ConsentAnonId = z.string().regex(/^[A-Za-z0-9_-]{16}$/);

/** The stored choice (user_settings.consent, ≈ 120 B; @repo/db/json consent.ts re-exports it). */
export const ConsentV1 = z.object({
  v: z.literal(1),
  analytics: z.boolean(),
  replay: z.boolean(),
  marketing: z.boolean(),
  at: z.iso.datetime(),
  source: ConsentSource,
});
export type ConsentV1 = z.infer<typeof ConsentV1>;

export const ConsentRequest = z.object({
  v: z.literal(1),
  analytics: z.boolean(),
  replay: z.boolean(),
  marketing: z.boolean(),
  method: ConsentMethod,
  source: ConsentSource,
  /** From the cookie when signed out. */
  anonId: ConsentAnonId.optional(),
});
export type ConsentRequest = z.infer<typeof ConsentRequest>;

/** PUT and GET. `null` = no stored choice (signed out, or none yet). */
export const ConsentResponse = z.object({ consent: ConsentV1.nullable() });
export type ConsentResponse = z.infer<typeof ConsentResponse>;
