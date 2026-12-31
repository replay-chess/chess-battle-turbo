// POST /api/learn/openings/{slug}/drill (phase-08 plan §7.3 LRN-3, D8-10, §8.8): a finished line drill becomes (or
// reviews) the member's OPENING card. Member only (402 from route()); 404 while `learn-v3` is off and for an unknown
// opening; 409 `conflict {reason: drill_not_available}` for a line under 4 plies. Natural idempotency on
// `clientAttemptId` (a replay answers the card as it stands, nothing written twice). `train-write` 120 / 60 s (P5's
// bucket); `no-store`. After the commit (`after()`): the server event `opening_card_saved`.
import { learnEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { getFlags } from "@/lib/flags";
import { captureOpeningCardSaved, saveOpeningDrill } from "@/lib/train/opening-cards.server";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const POST = route(learnEndpoints.openingDrill, async (ctx) => {
  const viewer = ctx.viewer!;
  if (!(await getFlags(viewer))["learn-v3"]) throw new ApiError("not_found");
  const { card, event } = await saveOpeningDrill(viewer, ctx.params.slug, ctx.body, ctx.now);
  ctx.after(() => captureOpeningCardSaved(event, viewer.ref));
  return { card };
});
