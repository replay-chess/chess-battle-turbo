// The web half of the tournament start reminder (phase-12 plan §7.8, D12-10, D-I; interface check §1.2 "producers"):
// binds DOM's reminder rules (@repo/domain/tournaments/reminders) to P10's notification writers, so the row and its
// NOTIFY_DISPATCH drain row are written by P10's own statements (`insertNotificationSql`, `notifyDispatchJobSql`) inside
// the join transaction. P10's producer rules hold: nothing is written while `account-v3` is off for the member, the
// delivery statuses come from the member's `tournament_start` channel and device (none enabled → no row), and the
// worker is woken with the row's runAt after the commit (`kickAt`, never throws). Sends go through P10's transports
// (dry-run email locally, the push sink in tests).
import type { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import {
  reminderCopy,
  reminderDedupeKey,
  reminderRunAt,
  type ReminderWriter,
} from "@repo/domain/tournaments/reminders";
import type { DispatchWriter } from "@repo/domain/tournaments/lifecycle";
import type { Viewer } from "@/lib/auth/viewer";
import { accountV3Gate, loadNotifyUser, plannedDelivery } from "@/lib/notify/dispatch-policy.server";
import { kickAt, notifyDispatchJobSql } from "@/lib/notify/jobs.server";
import { insertNotificationSql, newNotificationRef } from "@/lib/notify/producers.server";

/**
 * The join's reminder writer for this member, or undefined when P10 would write nothing (flag off, inactive, no
 * enabled channel). One statement (P10's member read) before the transaction, only with the flag on.
 */
export async function reminderWriterFor(viewer: Viewer, now: Date, db: SqlClient): Promise<ReminderWriter | undefined> {
  if (!(await accountV3Gate(viewer))) return undefined;
  const user = await loadNotifyUser({ $queryRaw: <T,>(q: Prisma.Sql) => Promise.resolve(db.$queryRaw<T>(q)) }, viewer.id, now);
  if (!user || !user.isActive) return undefined;
  const delivery = plannedDelivery("TOURNAMENT_STARTING", user);
  if (!delivery) return undefined;
  return async (tx, input) => {
    const runAt = reminderRunAt(input.startsAt, input.now);
    const copy = reminderCopy({ slug: input.slug, name: input.name, startsAt: input.startsAt });
    const inserted = await tx.$queryRaw<{ ref: string }[]>(
      insertNotificationSql(
        {
          userId: input.userId,
          kind: "TOURNAMENT_STARTING",
          dedupeKey: reminderDedupeKey(input.tournamentRef, input.userRef),
          title: copy.title,
          body: copy.body,
          url: copy.url,
          data: copy.data,
          runAt,
          ...delivery,
        },
        newNotificationRef(input.now.getTime()),
        input.now,
      ),
    );
    if (!inserted.length) return null;
    await tx.$queryRaw(notifyDispatchJobSql(runAt));
    return runAt;
  };
}

/** The NOTIFY_DISPATCH row for reminders a lifecycle write moved (delay, admin edit). */
export const dispatchWriter: DispatchWriter = async (tx, runAt) => {
  await tx.$queryRaw(notifyDispatchJobSql(runAt));
};

/** Wakes the worker for a reminder due at `runAt` (call from `after()`; never throws). */
export async function kickReminder(runAt: Date): Promise<void> {
  await kickAt(runAt, "notify").catch(() => undefined);
}
