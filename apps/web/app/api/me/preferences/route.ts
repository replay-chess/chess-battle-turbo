// ME-3a `GET /api/me/preferences` and ME-3b `PATCH /api/me/preferences` (phase-09 plan §7.1, §5.4 prefs row, §7.5).
//
// GET: `private-etag` with `ETag: "<viewer ref>-<prefsVersion>"`. A revalidation (If-None-Match) runs the version probe only and
// answers 304 when it matches (one statement, no body); otherwise the document (one statement), zod defaults and
// version 0 for a member without a row.
// PATCH: per-leaf last write wins, never 412 (`baseVersion` is informational); `"prefsVersion" + 1` and the upsert in
// ONE statement (@repo/domain/prefs). Unknown keys and other sections are stripped by the contract; an invalid leaf is
// 400. Bucket `prefs` 120 / 60 s per user. After the response, `prefs:updated {version}` goes to the member's user room
// (lib/prefs/emit.server.ts), so other devices refetch; an empty patch writes and emits nothing.
//
// Not gated by `play-hub-v3`: it is a data API that nothing calls while the flag is off (only the v3 hub mounts the
// prefs store), and Phase 10's Settings reuse it. Auth "user": a signed-in non-member keeps their preferences too.
//
// Phase 10 (plan §5.3, §7.3 ME-3b, §8.10): every section is writable. A patch that writes `notifications` recomputes the
// derived reminder columns and the push/email opt-ins with lib/prefs/derived.ts in the same write (@repo/domain/prefs);
// after the response, when `account-v3` is on for the member and the reminder minute moved, the next run of the new
// minute inside 26 h gets its NOTIFY_REMINDERS row and a worker kick (lib/prefs/reminder-run.server.ts).
import { REMINDER_TIMES } from "@repo/contracts/http/notifications.plain";
import { ApiError } from "@/lib/api/api-error";
import { isNonProdApp } from "@/lib/billing/products";
import { playEndpoints } from "@repo/contracts/http/registry";
// The domain modules directly, not the `server-only` entry: route modules are also loaded by the tsx contract and
// authz walkers (test/api/contract.test.ts), where `server-only` does not resolve. This file is server code by itself.
import { getPreferences, getPrefsVersion } from "@repo/domain/prefs/getPreferences";
import { patchPreferences } from "@repo/domain/prefs/patchPreferences";
import { viewerEtag } from "@/lib/api/etag";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { getFlags } from "@/lib/flags";
import { deriveNotificationColumns } from "@/lib/prefs/derived";
import { emitPrefsUpdated } from "@/lib/prefs/emit.server";
import { reminderMinuteMoved, upsertReminderRun } from "@/lib/prefs/reminder-run.server";
import { serverMetric } from "@/lib/p10/metrics.server";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(
  {
    ...playEndpoints.prefsGet,
    etagProbe: async (ctx) => viewerEtag(ctx.viewer!, String(await getPrefsVersion(rawDb(prisma), ctx.viewer!.id))),
  },
  async (ctx) => {
    const data = await getPreferences(rawDb(prisma), ctx.viewer!.id);
    return respondWith(data, { etag: viewerEtag(ctx.viewer!, String(data.version)) });
  },
);

export const PATCH = route(playEndpoints.prefsUpdate, async (ctx) => {
  const viewer = ctx.viewer!;
  const now = ctx.now;
  const db = rawDb(prisma);
  // The `debug-reminder` test hook's free reminder times (features/notifications/debug-reminder.ts): non-production only.
  const reminderTime = ctx.body.patch.notifications?.reminderTime;
  if (reminderTime !== undefined && !(REMINDER_TIMES as readonly string[]).includes(reminderTime) && !isNonProdApp()) {
    throw new ApiError("validation_failed", { fields: { "patch.notifications.reminderTime": "Choose one of the reminder times." } });
  }
  const { data, changed, derived } = await patchPreferences(db, viewer.id, ctx.body.patch, { derive: deriveNotificationColumns, now });
  // §10.2 `prefs.patch.conflicts` (FIX-1, verify-1 M10): the client's `baseVersion` was stale (another device or tab
  // saved in between; last write wins per leaf, so it is counted, never refused).
  if (changed && ctx.body.baseVersion < data.version - 1) {
    serverMetric("count", "prefs.patch.conflicts", 1);
  }
  if (changed) ctx.after(() => emitPrefsUpdated(viewer.ref, data.version));
  const minute = derived?.values.reminderUtcMinute ?? null;
  if (derived && reminderMinuteMoved(derived.previousReminderUtcMinute, minute)) {
    ctx.after(async () => {
      if ((await getFlags(viewer))["account-v3"]) await upsertReminderRun(minute, now, { db: prisma });
    });
  }
  return data;
});
