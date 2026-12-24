// JSON column registry entry of M11 (phase-11 plan 6.1; data-model §2.6, §9): the stored cookie-consent choice
// ConsentV1 { v: 1, analytics, replay, marketing, at, source } (≈ 120 B), written only by PUT /api/consent and read only
// by GET /api/consent for a signed-in user on a new device (plan 8.5). The column it belongs in, user_settings.consent,
// is P9's (M9); until P9 merges, the newest consent_records row of the user stands in for it (the P9 stored-choice
// adapter, interface check 2), and buildConsentFromRecord() turns that row into the same document.
//
// The schema is defined once, in @repo/contracts/http/consent (the wire response carries the same document), so the
// stored shape and the API cannot drift. Writers validate (`buildConsent` throws); readers are lenient
// (`parseConsent` returns null for a value an older or newer build wrote: the client then shows the bar again).
import { ConsentV1, CONSENT_VERSION, type ConsentSource } from "@repo/contracts/http/consent";

export { ConsentV1, CONSENT_VERSION };

/** consent_records.method values (VarChar(16)). */
export const CONSENT_METHODS_DB = ["accept_all", "reject", "save"] as const;
/** consent_records.source values (VarChar(12)). */
export const CONSENT_SOURCES_DB = ["banner", "settings", "app"] as const;

/** Writer side: validates and returns the document, throws a ZodError on any mismatch. */
export function buildConsent(doc: unknown): ConsentV1 {
  return ConsentV1.parse(doc);
}

/** Reader side: the document, or null for a value that is not a valid v1 document. */
export function parseConsent(raw: unknown): ConsentV1 | null {
  const r = ConsentV1.safeParse(raw);
  return r.success ? r.data : null;
}

/** The columns of a consent_records row that make up a choice. */
export type ConsentRecordChoice = {
  version: string;
  analytics: boolean;
  replay: boolean;
  marketing: boolean;
  source: string;
  createdAt: Date;
};

/**
 * The stored choice a consent_records row proves, or null when the row is from another policy version or names an
 * unknown source (the visitor is then asked again).
 */
export function buildConsentFromRecord(row: ConsentRecordChoice): ConsentV1 | null {
  if (row.version !== CONSENT_VERSION) return null;
  if (!(CONSENT_SOURCES_DB as readonly string[]).includes(row.source)) return null;
  return parseConsent({
    v: 1,
    analytics: row.analytics,
    replay: row.replay,
    marketing: row.marketing,
    at: row.createdAt.toISOString(),
    source: row.source as ConsentSource,
  });
}
