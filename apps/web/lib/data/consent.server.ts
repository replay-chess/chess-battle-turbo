// Cookie-consent data (phase-11 plan §7.3 A4/A4g, §6.3, §7.7, D7; owner WP-G). Server only.
//
// - recordConsent: the proof row and, for a signed-in user, the stored choice, in one transaction batch.
//     signed in  → INSERT consent_records ("userId", version, analytics, replay, marketing, method, source, country)
//                  + the user_settings.consent upsert (lib/consent/stored-choice.server.ts; P10 swap)
//     signed out → INSERT … ("anonId", …) only when a category is on; a rejection writes nothing (nothing to prove)
// - getStoredConsent: the signed-in user's stored choice (one indexed read; signed out never reaches the DB).
// - pruneConsentRecords: the daily cron's 24-month retention (§7.7, §11 "PII retention").
import type { PrismaClient } from "@repo/db";
import { buildConsent, type ConsentV1 } from "@repo/db/json";
import { readStoredChoice, storedChoiceWrites } from "@/lib/consent/stored-choice.server";
import { CONSENT_VERSION, type ConsentChoice } from "@/lib/consent/cookie";

/** consent_records are kept 24 months (plan §6.3, §11). */
export const CONSENT_RETENTION_MONTHS = 24;

export type ConsentDb = Pick<PrismaClient, "consentRecord" | "userSettings" | "$transaction">;

export type RecordConsentInput = {
  userId: bigint | null;
  choice: ConsentChoice;
  method: "accept_all" | "reject" | "save";
  /** `app` = the native apps (docs/native, 11-profile-settings-onboarding.md B10). */
  source: "banner" | "settings" | "app";
  /** Signed out only (signed-in rows carry the user id instead). */
  anonId: string | null;
  /** x-vercel-ip-country (2 letters) or null. */
  country: string | null;
  now: Date;
};

export type RecordConsentResult = { consent: ConsentV1; wrote: boolean };

/** Whether a choice must be stored (D7: anonymous rejections are not). */
export function shouldStore(userId: bigint | null, choice: ConsentChoice): boolean {
  return userId !== null || choice.analytics || choice.replay || choice.marketing;
}

/** A two-letter ISO country from the edge header, else null (never anything else in the column). */
export function countryOf(header: string | null | undefined): string | null {
  const c = header?.trim().toUpperCase() ?? "";
  return /^[A-Z]{2}$/.test(c) && c !== "XX" ? c : null;
}

export async function recordConsent(db: ConsentDb, input: RecordConsentInput): Promise<RecordConsentResult> {
  const consent = buildConsent({
    v: 1,
    analytics: input.choice.analytics,
    replay: input.choice.replay,
    marketing: input.choice.marketing,
    at: input.now.toISOString(),
    source: input.source,
  });
  if (!shouldStore(input.userId, input.choice)) return { consent, wrote: false };
  const insert = db.consentRecord.create({
    data: {
      userId: input.userId,
      anonId: input.userId === null ? input.anonId : null,
      version: CONSENT_VERSION,
      analytics: input.choice.analytics,
      replay: input.choice.replay,
      marketing: input.choice.marketing,
      method: input.method,
      source: input.source,
      country: input.country,
      createdAt: input.now,
    },
    select: { id: true },
  });
  const extra = input.userId === null ? [] : storedChoiceWrites(db, input.userId, consent);
  if (extra.length === 0) await insert;
  else await db.$transaction([insert, ...extra]);
  return { consent, wrote: true };
}

export async function getStoredConsent(db: ConsentDb, userId: bigint): Promise<ConsentV1 | null> {
  return readStoredChoice(db, userId);
}

/** The prune statement (parameterised; `(text, ...values)` like rawDb(), lib/games/snapshot.server.ts). */
export const PRUNE_CONSENT_SQL =
  'DELETE FROM consent_records WHERE "createdAt" < ($1::timestamp - make_interval(months => $2::int))';

/** Deletes proof rows older than 24 months before `now` (a seq scan of a small table, plan §6.3); returns the count. */
export async function pruneConsentRecords(db: Pick<PrismaClient, "$executeRawUnsafe">, now: Date): Promise<number> {
  return db.$executeRawUnsafe(PRUNE_CONSENT_SQL, now, CONSENT_RETENTION_MONTHS);
}
