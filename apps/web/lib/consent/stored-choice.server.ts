// The signed-in user's stored cookie choice (Phase 11 plan D7, §7.3 A4/A4g). Server only.
//
// The choice lives in `user_settings.consent` (Phase 9's M9 column; ConsentV1 with the ISO `at` of the choice). Phase 10
// swapped Phase 11's stand-in (the newest consent_records row) for the column now that P9 is merged:
//   read   SELECT consent FROM user_settings WHERE "userId" = $1           →  parseConsent(row.consent)   (1 statement)
//   write  INSERT INTO user_settings ("userId", consent, "updatedAt") VALUES ($1, $2, now())
//          ON CONFLICT ("userId") DO UPDATE SET consent = EXCLUDED.consent, "updatedAt" = now()
// The write touches only `consent` (never `prefs`/`prefsVersion` or the P10 derived columns), so it cannot race the
// preferences writer. consent_records stays the audit trail (index consent_records_userId_id_idx kept).
// Callers (lib/data/consent.server.ts) never change: they batch `storedChoiceWrites()` with the proof insert in one
// transaction and read through `readStoredChoice()`.
import type { Prisma, PrismaClient } from "@repo/db";
import { parseConsent, type ConsentV1 } from "@repo/db/json";

type Db = Pick<PrismaClient, "userSettings">;

/** The stored choice of `userId`, or null (none yet, or a value of another policy version). One PK statement. */
export async function readStoredChoice(db: Db, userId: bigint): Promise<ConsentV1 | null> {
  const row = await db.userSettings.findUnique({ where: { userId }, select: { consent: true } });
  return parseConsent(row?.consent ?? null);
}

/** The statement that stores `consent` for `userId`, batched by the caller with the proof insert. */
export function storedChoiceWrites(db: Db, userId: bigint, consent: ConsentV1): Prisma.PrismaPromise<unknown>[] {
  const value = consent as unknown as Prisma.InputJsonValue;
  return [
    db.userSettings.upsert({
      where: { userId },
      create: { userId, consent: value },
      update: { consent: value },
      select: { userId: true },
    }),
  ];
}
