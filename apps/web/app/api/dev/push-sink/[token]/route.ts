// DEV-3 local push sink (test hook `dev-push-sink`, phase-10 plan §7.11; build plan rule 6: no real push).
//
//   POST /api/dev/push-sink/new      with `x-e2e-token`, signed in: creates a sink for the caller and stores its push
//                                    subscription through the product's upsert (lib/notify/subscriptions), endpoint
//                                    `<this origin>/api/dev/push-sink/<token>` (http on the loopback e2e server, which the
//                                    worker's sender accepts outside production) → 201 `{ token, id }`
//   POST /api/dev/push-sink/<token>  what the worker's web-push sends (no e2e token: the worker is the push service's
//                                    client) → 201, kept and decrypted in memory; an unknown token → 410 (gone: the
//                                    dispatcher then deletes that subscription, as with a real push service)
//   GET  /api/dev/push-sink/<token>  with `x-e2e-token`: `{ received, items: [{ at, headers, payload, bytes }] }`
//
// Only with testHooksEnabled(); 404 otherwise (prod-guard.spec.ts). Not a route() handler (as /api/dev/emit): a
// production build must answer 404 to every request shape. ("new" is never a sink token: those are 24 base64url chars.)
import { NextResponse, type NextRequest } from "next/server";
import { errorResponse } from "@/lib/auth/error-response";
import { tokenMatchesSecret } from "@/lib/auth/secrets";
import { testHooksEnabled } from "@/lib/env-server";

export const dynamic = "force-dynamic";

const MAX_PUSH_BYTES = 4_096;
const notFound = () => errorResponse("not_found", "Not found.");
const e2e = (req: NextRequest) => tokenMatchesSecret(req.headers.get("x-e2e-token"), process.env.E2E_TEST_TOKEN);

type Ctx = { params: Promise<{ token: string }> };

async function register(req: NextRequest): Promise<NextResponse> {
  const { getViewer } = await import("@/lib/auth/viewer");
  const viewer = await getViewer();
  if (!viewer) return errorResponse("unauthorized", "Sign in first.");
  const [{ createSink }, { upsertSubscription }, { prisma }] = await Promise.all([
    import("@/lib/notify/push-sink.server"),
    import("@/lib/notify/subscriptions.server"),
    import("@/lib/prisma"),
  ]);
  const sink = createSink(viewer.id.toString());
  const endpoint = `${req.nextUrl.origin}/api/dev/push-sink/${sink.token}`;
  const sub = await upsertSubscription(
    prisma,
    viewer.id,
    { endpoint, keys: { p256dh: sink.p256dh, auth: sink.auth }, platform: "desktop", userAgent: "push-sink" },
    new Date(),
  );
  return NextResponse.json({ data: { token: sink.token, id: sub.ref } }, { status: 201, headers: { "cache-control": "no-store" } });
}

export async function POST(req: NextRequest, { params }: Ctx): Promise<NextResponse> {
  if (!testHooksEnabled()) return notFound();
  const { token } = await params;
  if (token === "new") return e2e(req) ? register(req) : notFound();
  const body = Buffer.from(await req.arrayBuffer());
  if (body.length > MAX_PUSH_BYTES) return new NextResponse(null, { status: 413 });
  const { recordPush } = await import("@/lib/notify/push-sink.server");
  if (!recordPush(token, req.headers, body, new Date())) return new NextResponse(null, { status: 410 });
  return new NextResponse(null, { status: 201 });
}

export async function GET(req: NextRequest, { params }: Ctx): Promise<NextResponse> {
  if (!testHooksEnabled() || !e2e(req)) return notFound();
  const { token } = await params;
  const { sinkOf } = await import("@/lib/notify/push-sink.server");
  const sink = sinkOf(token);
  if (!sink) return notFound();
  return NextResponse.json({ data: { received: sink.received.length, items: sink.received } }, { headers: { "cache-control": "no-store" } });
}
