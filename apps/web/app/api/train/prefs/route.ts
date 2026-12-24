// PATCH /api/train/prefs (phase-05 plan §7.2 W8, §7.3): the only writer of training prefs (time zone, day start,
// release hour, cap, new per day, auto-grade). `train-write` 120 / 60 s.
//
// Phase 10 (plan §4.18, §7.3 W8): Settings › Training writes here. When the zone changed, after the commit:
// `profile:updated {fields:["timeZone"]}` to the member's own room (other tabs and devices refetch the viewer) and,
// with `account-v3` on, the next run of the recomputed reminder minute (lib/prefs/reminder-run.server.ts).
//
// GET (native 01 B7): the same six fields, as Settings › Training shows them. Writes nothing.
import { trainEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { getFlags } from "@/lib/flags";
import { emitProfileUpdated } from "@/lib/prefs/emit.server";
import { reminderMinuteMoved, upsertReminderRun } from "@/lib/prefs/reminder-run.server";
import { prisma } from "@/lib/prisma";
import { trainDeps } from "@/lib/train/db.server";
import { readTrainPrefs, updatePrefsWithEffects } from "@/lib/train/prefs.server";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(trainEndpoints.prefsGet, async (ctx) => readTrainPrefs(ctx.viewer!));

export const PATCH = route(trainEndpoints.prefs, async (ctx) => {
  const viewer = ctx.viewer!;
  const now = ctx.now;
  const { prefs, timeZoneChanged, reminder } = await updatePrefsWithEffects(viewer, ctx.body, trainDeps(), now);
  if (timeZoneChanged) {
    ctx.after(async () => {
      if (!(await getFlags(viewer))["account-v3"]) return;
      await emitProfileUpdated(viewer.ref, ["timeZone"]);
      if (reminder && reminderMinuteMoved(reminder.previous, reminder.next)) await upsertReminderRun(reminder.next, now, { db: prisma });
    });
  }
  return prefs;
});
