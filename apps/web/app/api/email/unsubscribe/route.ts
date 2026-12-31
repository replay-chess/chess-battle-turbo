// ME-17b `POST /api/email/unsubscribe?t=` (phase-10 plan §7.1, §7.3; RFC 8058): the target of the `List-Unsubscribe`
// one-click header (body `List-Unsubscribe=One-Click`, form-encoded, sent by the mail client) and of the page's button.
// The signed token is the only authority (no session): bad, tampered or expired → 410 `gone`. Turns the channel's email
// off through `patchPreferences` (all channels for `all`) and, after the response, tells the member's devices
// (`prefs:updated`). The body is not read: its content does not change the answer (both callers mean "unsubscribe").
import { accountEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { emitPrefsUpdated } from "@/lib/prefs/emit.server";
import { captureNotifyServerEvent } from "@/lib/notify/telemetry.server";
import { applyUnsubscribe } from "@/lib/notify/unsubscribe.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 10; // phase-10 plan §7.1

export const POST = route(accountEndpoints.emailUnsubscribe, async (ctx) => {
  const out = await applyUnsubscribe(prisma, ctx.query.t, ctx.now);
  if (!out.ok) throw new ApiError("gone", { details: { reason: "expired" } });
  if (out.changed && out.version !== null) {
    const { userRef, version } = out;
    ctx.after(() => emitPrefsUpdated(userRef, version));
  }
  const { kind, userRef } = out;
  ctx.after(() => captureNotifyServerEvent("email_unsubscribed", { kind }, userRef));
  return { kind, done: true as const };
});
