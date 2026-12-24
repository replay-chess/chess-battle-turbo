// Consent events (phase-11 plan §10.1, S21; D6; TST X6). `consent_choice` fires only when analytics becomes true,
// right after PostHog is loaded and `opt_in_capturing` ran (so a rejection is never sent: nothing may be sent
// without consent). `consent_settings_opened` fires only for a visitor who already consented to analytics.
import { z } from "zod";

/** CT http/consent ConsentMethod and ConsentSource. */
export const CONSENT_METHODS = ["accept_all", "reject", "save"] as const;
export const CONSENT_SOURCES = ["banner", "settings", "app"] as const;
export const CONSENT_SETTINGS_FROM = ["footer", "settings", "menu"] as const;

export const consentClientEvents = {
  consent_choice: z
    .object({
      analytics: z.boolean(),
      replay: z.boolean(),
      marketing: z.boolean(),
      method: z.enum(CONSENT_METHODS),
      source: z.enum(CONSENT_SOURCES),
    })
    .strict(),
  consent_settings_opened: z.object({ from: z.enum(CONSENT_SETTINGS_FROM) }).strict(),
} as const;

export const consentEvents = { ...consentClientEvents } as const;
