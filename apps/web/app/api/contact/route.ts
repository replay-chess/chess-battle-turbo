// A3 `POST /api/contact` (phase-11 plan §7.1, §7.3 A3, §8.11, D9, D20; owner WP-B). The contact form's one write.
//
// 1. route(): auth optional, 16 KB body, the `contact-burst` bucket (2 / 60 s per IP), the contract's body schema
//    (400 `validation_failed` with the field map). CSRF: the P1 middleware refuses a cross-site POST.
// 2. BotID (`checkBotId`, on Vercel only; the client protects this path in instrumentation-client.ts): a bot → 403.
// 3. `Idempotency-Key` required (P2's idempotency_keys): a replay answers the stored 202 with `Idempotent-Replayed`
//    (the offline retry of the same draft never stores a second row); the same key with another body → 422.
//    Scope: the viewer's id, or a negative number from the IP hash for an anonymous sender.
// 4. Inside the idempotent run (lib/support/contact.server.ts): the durable hourly limits from support_requests
//    (5 per IP hash, 3 per email; SPAM rows count) → 429 `rate_limited` with retryAfterSec; the honeypot stores a
//    SPAM row; otherwise a RECEIVED row → 202 `{ data: { reference } }`.
// 5. after(): the email (Resend, or the dry-run hook) → SENT | FAILED. A replay or a SPAM row sends nothing.
import { contactEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import {
  IDEMPOTENCY_REPLAYED_HEADER,
  readIdempotencyKey,
  requestHash,
  withIdempotency,
} from "@/lib/api/idempotency";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { behindSwitch } from "@/lib/p11/api-gate";
import { resolveIpPepper } from "@/lib/rate-limit-db";
import {
  anonIdempotencyUserId,
  contactIpHash,
  type CreateOutcome,
} from "@/lib/support/contact.server";
import { contactRouteDeps } from "@/lib/support/contact-deps.server";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

let pepper: string | undefined;

export const POST = behindSwitch(
  "publicV3",
  route(contactEndpoints.create, async (ctx) => {
    const key = readIdempotencyKey(ctx.req.headers, { required: true })!;
    const routeDeps = getRouteDeps();
    const deps = contactRouteDeps();

    const verdict = await deps.botCheck();
    if (verdict.isBot)
      throw new ApiError("forbidden", { message: "Your message didn't send." });

    const ip = routeDeps.clientIp(ctx.req.headers);
    pepper ??= resolveIpPepper(routeDeps.env);
    const ipHash = ip ? contactIpHash(ip, pepper) : null;
    const viewer = ctx.viewer;
    const db = await deps.db();

    let created: CreateOutcome | null = null;
    const out = await withIdempotency<{ reference: string }>(
      db,
      {
        userId: viewer ? viewer.id : anonIdempotencyUserId(ipHash),
        key,
        route: contactEndpoints.create.id,
        hash: requestHash(ctx.body),
        now: ctx.now,
      },
      async () => {
        const { createSupportRequest } = await import(
          "@/lib/support/contact.server"
        );
        created = await createSupportRequest(db, {
          body: ctx.body,
          viewer,
          ipHash,
          userAgent: ctx.req.headers.get("user-agent"),
          now: ctx.now,
          env: routeDeps.env,
        });
        return { status: 202, body: { reference: created.reference } };
      },
    );
    ctx.timing.mark("write");

    const fresh = created as CreateOutcome | null;
    if (fresh && !fresh.spam) {
      const id = fresh.id;
      // fix-r28: `contact_received`: a stored message (never a replay or a honeypot row). The topic and whether the
      // sender was signed in; never the text, the email or the name. A signed-out sender has no person behind it.
      // fix-r29: the event waits for the delivery and carries its outcome. The form answers 202 once the message is
      // stored (a failed send is retried by the support cron, so the sender is right to see "sent"); the event said
      // nothing about the send, so a failed delivery counted like a delivered one.
      const topic = ctx.body.topic;
      ctx.after(async () => {
        const delivery = await deps.deliver(id).catch(() => "failed" as const);
        const { ANONYMOUS_DISTINCT_ID, captureServerEvent } = await import("@/lib/analytics/server-capture");
        await captureServerEvent("contact_received", { topic, signed_in: viewer !== null, delivery }, viewer ? viewer.ref : ANONYMOUS_DISTINCT_ID, { anonymous: viewer === null });
      });
    }
    return respondWith(out.body, {
      status: 202,
      ...(out.replayed
        ? { headers: { [IDEMPOTENCY_REPLAYED_HEADER]: "true" } }
        : {}),
    });
  }),
);
