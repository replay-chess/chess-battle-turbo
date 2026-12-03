// The derived notification columns after a time-zone write (phase-10 plan §8.10; verify-2 C2). Every writer of
// `users."timeZone"` (train prefs W8, the auto-import switch ACC-5, onboarding ME-4) re-derives `reminderUtcMinute` and
// the quiet-hour minutes from the member's stored `prefs.notifications` and the zone NOW stored on the users row, so a
// zone change never leaves the reminder on the old zone's minute (early or late until the member saved notifications
// again; `p10-dst` only touches zones whose offset changes).
//
// One locked read (`user_settings` FOR UPDATE joined to the users row) and, only when a column moved, one UPDATE. Rows
// without `prefs.notifications` (account-v3 never wrote them: flag off) are left alone, so the flag-off path is one
// index read. Run it inside the zone write's transaction, or right after it commits (it reads the committed zone, so
// two racing zone writes still end on the last one's minutes). Server code; no `server-only` guard (int tests import it).
import { Prisma } from "@repo/db";
import { NotificationPrefs } from "@repo/contracts/http/preferences";
import { derivedSetItems } from "@repo/domain/prefs/deriveColumns";
import { deriveNotificationColumns } from "./derived";

export interface ZoneDb {
  $queryRaw<T = unknown>(query: Prisma.Sql): PromiseLike<T>;
  $executeRaw(query: Prisma.Sql): PromiseLike<number>;
}

/** The reminder minute before and after (null: the member has no notification prefs, nothing was derived). */
export type ZoneReminderEffect = { previous: number | null; next: number | null };

type Row = { prefs: unknown; reminderUtcMinute: number | null; quietStartUtcMinute: number | null; quietEndUtcMinute: number | null; timeZone: string | null };

export async function rederiveForStoredZone(db: ZoneDb, userId: bigint, now: Date): Promise<ZoneReminderEffect | null> {
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`SELECT s.prefs, s."reminderUtcMinute", s."quietStartUtcMinute", s."quietEndUtcMinute", u."timeZone"
    FROM user_settings s JOIN users u ON u.id = s."userId"
   WHERE s."userId" = ${userId} AND s.prefs ? 'notifications'
     FOR UPDATE OF s`);
  const row = rows[0];
  if (!row) return null;
  const stored = (row.prefs as { notifications?: unknown } | null)?.notifications ?? {};
  const values = deriveNotificationColumns(NotificationPrefs.parse(stored), row.timeZone || "UTC", now);
  const n = (v: number | null) => (v === null ? null : Number(v));
  const previous = n(row.reminderUtcMinute);
  if (
    values.reminderUtcMinute === previous &&
    values.quietStartUtcMinute === n(row.quietStartUtcMinute) &&
    values.quietEndUtcMinute === n(row.quietEndUtcMinute)
  ) {
    return { previous, next: previous };
  }
  await db.$executeRaw(Prisma.sql`UPDATE user_settings SET ${Prisma.join(derivedSetItems(values), ", ")} WHERE "userId" = ${userId}`);
  return { previous, next: values.reminderUtcMinute };
}
