// The signed-in user's stored cookie choice: the P9 stored-choice ADAPTER (interface check §2, row "P9
// UserSettings.consent"; owner WP-G). Server only.
//
// The plan (D7, §7.3 A4/A4g) keeps a signed-in user's choice in `user_settings.consent`, a column Phase 9's M9 creates.
// Phase 9 is not in this base, so until it merges the newest `consent_records` row of the user stands in for it:
//   read   SELECT version, analytics, replay, marketing, source, "createdAt" FROM consent_records
//          WHERE "userId" = $1 ORDER BY id DESC LIMIT 1          (index consent_records_userId_id_idx, M11)
//   write  nothing extra: PUT /api/consent's proof row IS the stored choice.
// After the P9 merge (cross-phase note in the WP-G hand-back, patch `WP-G-p9-stored-choice-swap.patch`):
//   read   SELECT consent FROM user_settings WHERE "userId" = $1  →  parseConsent(row.consent)
//   write  INSERT INTO user_settings ("userId", consent, "updatedAt") VALUES ($1, $2, now())
//          ON CONFLICT ("userId") DO UPDATE SET consent = EXCLUDED.consent, "updatedAt" = now()
// Callers (lib/data/consent.server.ts) never change: they batch `storedChoiceWrites()` with the proof insert in one
// transaction and read through `readStoredChoice()`.
import type { Prisma, PrismaClient } from "@repo/db";
import { buildConsentFromRecord, type ConsentV1 } from "@repo/db/json";

type Db = Pick<PrismaClient, "consentRecord">;

/** The stored choice of `userId`, or null (none yet, or a row of another policy version). One indexed statement. */
export async function readStoredChoice(db: Db, userId: bigint): Promise<ConsentV1 | null> {
  const row = await db.consentRecord.findFirst({
    where: { userId },
    orderBy: { id: "desc" },
    select: { version: true, analytics: true, replay: true, marketing: true, source: true, createdAt: true },
  });
  return row ? buildConsentFromRecord(row) : null;
}

/**
 * The statements that store `consent` for `userId`, batched by the caller with the proof insert. Today none: the
 * proof row is what `readStoredChoice` reads. After P9 this returns the `user_settings` upsert.
 */
export function storedChoiceWrites(db: unknown, userId: bigint, consent: ConsentV1): Prisma.PrismaPromise<unknown>[] {
  // Until P9's user_settings exists the proof row is the stored choice: nothing else to write.
  void db;
  void userId;
  void consent;
  return [];
}
