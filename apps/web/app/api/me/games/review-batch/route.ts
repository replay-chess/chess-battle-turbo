// P10-1 `POST /api/me/games/review-batch {refs}` (phase-10 plan §7.1, §7.3): queues coach reviews for up to 50 of the
// viewer's games at JOB_PRIORITY.REVIEW_BATCH (below the band that streams per-ply progress, AP-10). Member only (402
// otherwise), `review-batch` 10 / 3600 s durable. `Idempotency-Key` is required: a replay of the same key and body answers
// the first body (`idempotency_keys`, P2), the same key with another body 422 `idempotency_key_reused`. One
// classification read, then P3's enqueue statement per eligible game (the job upsert, NONE → QUEUED and the gamesVersion
// bump together); the worker is kicked once in `after()`.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { IDEMPOTENCY_REPLAYED_HEADER, readIdempotencyKey, requestHash, withIdempotency } from "@/lib/api/idempotency";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import { accountV3Gate, reviewBatch } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route({ ...accountEndpoints.meGamesReviewBatch, gate: accountV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const key = readIdempotencyKey(ctx.req.headers, { required: true })!;
  const db = rawDb(prisma);
  const out = await withIdempotency(
    db,
    { userId: viewer.id, key, route: accountEndpoints.meGamesReviewBatch.id, hash: requestHash(ctx.body), now: ctx.now },
    async () => ({ status: 200, body: await reviewBatch(db, viewer, ctx.body.refs, { now: ctx.now, requestId: ctx.requestId, after: ctx.after }) }),
  );
  return respondWith(out.body, out.replayed ? { headers: { [IDEMPOTENCY_REPLAYED_HEADER]: "true" } } : {});
});
