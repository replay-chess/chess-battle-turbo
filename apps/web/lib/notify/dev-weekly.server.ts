// The weekly digest's "send now" for the manual dev checklist (phase-10 plan §12.9 item 6: `/dev/ui/account/notify?
// send=weekly`; FIX-1 verify-1 m17). Queues the caller's zone's NOTIFY_WEEKLY for the current ISO week, due now, under
// a dev-only dedupe key (the real Sunday row `wk:<tz>:<isoWeek>` is untouched), and kicks the worker. The worker then
// does exactly what the Sunday run does: members of that zone with the weekly opt-in and activity this week get their
// digest once (`weekly_progress:<ref>:<isoWeek>`). Reached only through the /dev pages (dev and test builds), as a
// POST (a server action, Origin-checked by Next) by a signed-in member with account-v3 on, never on a GET (verify-2 N2).
// Idempotent per zone and week (`wk:<tz>:<isoWeek>:dev`): repeating it queues nothing more (the members' own dedupe key
// already makes the digest once a week), so it cannot be used to load the worker.
import "server-only";
import { JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { enqueueJob } from "@repo/db/jobs";
import { isoWeekKey, wallClock, zoneOrUtc } from "@repo/domain/notify/zone";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { kickWorker } from "@/lib/services/analysis/kick";

/** One dev "send now" per zone and ISO week, beside (never instead of) the Sunday row `wk:<tz>:<isoWeek>`. */
export function devWeeklyDedupeKey(timeZone: string, isoWeek: string): string {
  return `wk:${timeZone}:${isoWeek}:dev`.slice(0, 120);
}

export async function sendWeeklyDigestNow(timeZone: string | null | undefined, now: Date): Promise<{ timeZone: string; isoWeek: string; jobId: string | null }> {
  const tz = zoneOrUtc(timeZone);
  const w = wallClock(now, tz);
  const isoWeek = isoWeekKey(w.y, w.m, w.d);
  const job = await enqueueJob(rawDb(prisma) as never, {
    kind: "NOTIFY_WEEKLY",
    priority: JOB_PRIORITY.NOTIFY,
    payload: { v: 1, timeZone: tz, isoWeek },
    dedupeKey: devWeeklyDedupeKey(tz, isoWeek),
    runAt: now,
  });
  if (job) await kickWorker({ v: 1, reason: "notify", runAt: now.toISOString() }).catch(() => undefined);
  return { timeZone: tz, isoWeek, jobId: job ? String(job.id) : null };
}
