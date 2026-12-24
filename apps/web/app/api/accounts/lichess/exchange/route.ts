// `POST /api/accounts/lichess/exchange` (docs/native R8; 11-profile-settings-onboarding.md §8.3, B1): the native apps'
// Lichess link. The app runs its own PKCE flow in the system's sign-in browser (its `state` is checked in the app) and
// sends the code here; this is the web callback's second half (lib/accounts/lichess-oauth.ts linkLichessWithCode): the
// exchange, the ownership proof, the link transaction, the token revoked before the answer. `redirectUri` must be one
// of the apps' own (the contract's list); Lichess compares it with the one the code was issued for.
//
// `Idempotency-Key` required: a code works once, so a retry after a lost answer replays the stored one. 201 a new link,
// 200 the same account again; 409 `linked_elsewhere` / `already_linked`; 502 `upstream_unavailable {provider}` when
// Lichess refuses the code or does not answer. The code and the verifier are never logged; the idempotency row keeps
// their hash only.
import type { LinkData } from "@repo/contracts/http/accounts";
import { accountsEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import { IDEMPOTENCY_REPLAYED_HEADER, readIdempotencyKey, requestHash, withIdempotency } from "@/lib/api/idempotency";
import { respondWith } from "@/lib/api/respond";
import { route } from "@/lib/api/route";
import { runLinkEffects } from "@/lib/accounts/effects";
import { requireImportFlag } from "@/lib/accounts/flag";
import { linkLichessWithCode } from "@/lib/accounts/lichess-oauth";
import { lichessLinkResult } from "@/lib/accounts/link-service";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

export const POST = route(accountsEndpoints.lichessExchange, async (ctx) => {
  const viewer = ctx.viewer!;
  await requireImportFlag(viewer);
  const key = readIdempotencyKey(ctx.req.headers, { required: true })!;
  const { code, codeVerifier, redirectUri, context } = ctx.body;
  const { telemetry } = getRouteDeps();
  const run = async (): Promise<{ status: number; body: LinkData }> => {
    const out = await linkLichessWithCode({
      code,
      verifier: codeVerifier,
      redirectUri,
      viewer,
      context,
      now: ctx.now,
      onError: (err) => telemetry.captureException(err, { tags: { route: accountsEndpoints.lichessExchange.id } }),
    });
    telemetry.setTag("lichess_result", out.kind === "conflict" ? out.reason : out.kind);
    if (out.kind === "failed") throw out.error;
    if (out.kind === "upstream") throw new ApiError("upstream_unavailable", { details: { provider: "lichess" } });
    if (out.kind === "conflict") throw new ApiError("conflict", { details: { reason: out.reason } });
    ctx.after(() => runLinkEffects(out.effects, { viewer, requestId: ctx.requestId, now: ctx.now }));
    const result = await lichessLinkResult(viewer.id, out, context, ctx.now);
    return { status: result.status, body: result.data };
  };
  const out = await withIdempotency(
    rawDb(prisma),
    { userId: viewer.id, key, route: accountsEndpoints.lichessExchange.id, hash: requestHash({ code, codeVerifier, redirectUri, context }), now: ctx.now },
    run,
  );
  return respondWith(out.body, {
    status: out.status === 201 ? 201 : 200,
    ...(out.replayed ? { headers: { [IDEMPOTENCY_REPLAYED_HEADER]: "true" } } : {}),
  });
});
