// POST /api/train/sessions/{ref}/end (phase-05 plan §7.2 W4, §7.3): ends the session and answers its summary; a second
// call answers the same summary. After a bank session the member's other devices hear `bank:due_changed`.
import { trainEndpoints } from "@repo/contracts/http/registry";
import { captureServerEvent } from "@/lib/analytics/server-capture";
import { route } from "@/lib/api/route";
import { bankDueNow, emitBankDueChanged } from "@/lib/train/events.server";
import { endSession } from "@/lib/train/sessions.server";
import { enqueueMilestones } from "@/lib/notify/producers.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route(trainEndpoints.sessionEnd, async (ctx) => {
  const viewer = ctx.viewer!;
  const out = await endSession(viewer, ctx.params.ref, ctx.body.reason, ctx.now);
  if (out.ended && (out.kind === "BANK" || out.kind === "DAILY")) {
    ctx.after(async () => emitBankDueChanged(viewer.ref, await bankDueNow(viewer, ctx.now), ctx.now));
  }
  // P10 (phase-10 plan §7.8): STREAK_7 / BANK_FIXED_50 move with training; account-v3 is checked for the member.
  if (out.ended) ctx.after(() => enqueueMilestones(prisma, { userId: viewer.id, trigger: "session", now: ctx.now }).catch(() => undefined));
  // fix-r28: `train_session_ended`, once per session (the call that moved it out of ACTIVE; a second call sends nothing).
  if (out.ended) {
    const { kind, stats } = out.summary;
    ctx.after(() => captureServerEvent("train_session_ended", { kind, solved: Math.min(500, stats.solved), total: Math.min(500, stats.total) }, viewer.ref));
  }
  return out.summary;
});
