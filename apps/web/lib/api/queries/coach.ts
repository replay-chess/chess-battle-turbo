"use client";

// Coach queries for the entry points (phase-07 plan §4.4, §4.5, §5.1, §5.5-§5.7). The coach screen itself owns its
// queries (features/coach/CoachScreen.tsx, useCoachStream.ts); these are what the pages that LINK to it need, kept
// apart so a review, the palette or the practice board never load the coach screen's modules:
//
//   coachContextQuery  CO-1 `qk.coach.context({scope:"game", gameRef})`: an entry point's hover / focus prefetch (D20:
//                      the key has no ply, so three key moments cost one CO-1). Same key and freshness as the screen.
//   coachSuggestionsQuery  CO-8 `qk.coach.suggestions("general")`: the ⌘K Ask chips (10 min fresh in memory).
//   fetchCoachHint     CO-6 POST /api/coach/hint: the practice hint's wording (`meta.errorUi: "inline"`).
//   useCoachEntry      the `coach` flag AND a member: every entry point renders only then (flag off → none).
//   useCoachPrefetch   pointer-enter / focus handlers: the route and the context, at most once a minute per game.
//
// Types only from the contracts (`import type`): zod never reaches these chunks (AP-12).
import type { CoachContext, CoachHint, CoachHintResponse, CoachSuggestions } from "@repo/contracts/http/coach";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useFlag } from "@/lib/flags/client";
import { api } from "../client";
import { qk } from "../keys";
import { meQuery } from "./me";

/** The screen's `CONTEXT_STALE_MS` (features/coach/CoachScreen.tsx; pinned equal by coach.test.ts). */
export const COACH_CONTEXT_STALE_MS = 60_000;
/** §5.5: the palette's chips stay fresh for 10 minutes in memory. */
export const COACH_SUGGESTIONS_STALE_MS = 10 * 60_000;

export async function fetchCoachContext(gameRef: string, signal?: AbortSignal): Promise<CoachContext> {
  const { data } = await api("/api/coach/context", { query: { scope: "game", gameRef }, signal });
  return data as CoachContext;
}

/** CO-1 for one game: the hover / focus prefetch of an entry point. */
export function coachContextQuery(gameRef: string) {
  return queryOptions({
    queryKey: qk.coach.context({ scope: "game", gameRef }),
    queryFn: ({ signal }): Promise<CoachContext> => fetchCoachContext(gameRef, signal),
    staleTime: COACH_CONTEXT_STALE_MS,
    meta: { object: "the coach", errorUi: "inline", paywall: "inline", rateLimitUi: "inline" },
  });
}

/** CO-8: the general chips of the palette's Ask mode. */
export function coachSuggestionsQuery() {
  return queryOptions({
    queryKey: qk.coach.suggestions("general"),
    queryFn: async ({ signal }): Promise<CoachSuggestions> =>
      (await api("/api/coach/suggestions", { query: { scope: "general" }, signal })).data as CoachSuggestions,
    staleTime: COACH_SUGGESTIONS_STALE_MS,
    retry: false,
    meta: { object: "the coach's suggestions", errorUi: "inline", paywall: "inline", rateLimitUi: "inline" },
  });
}

/** CO-6: the hint's wording for one position, level and best move (no `max-age`: reuse is the server's data cache). */
export async function fetchCoachHint(body: CoachHint, signal?: AbortSignal): Promise<CoachHintResponse> {
  const { data } = await api("/api/coach/hint", { method: "POST", body, signal });
  return data as CoachHintResponse;
}

/** The cached viewer only (`enabled: false`): an entry point never fetches `/api/me` itself (the app layout seeds it). */
function useCachedMember(): boolean {
  const { data } = useQuery({ ...meQuery, enabled: false, select: (me) => me.entitlement.member });
  return data === true;
}

/** True when the coach's entry points render for this viewer: the `coach` flag on and a member (§4.4 visibility). */
export function useCoachEntry(): boolean {
  const coach = useFlag("coach");
  const member = useCachedMember();
  return coach && member;
}

/**
 * Hover / focus intent on a link to `/review/<gameRef>/coach…`: prefetch the route and CO-1 (once a minute per game;
 * a fresh context is not fetched again). Spread the result on the link. No-op in demos.
 */
export function useCoachPrefetch(gameRef: string, href: string, enabled = true): { onPointerEnter?: () => void; onFocus?: () => void } {
  const qc = useQueryClient();
  const router = useRouter();
  if (!enabled) return {};
  const warm = () => {
    router.prefetch(href);
    void qc.prefetchQuery(coachContextQuery(gameRef));
  };
  return { onPointerEnter: warm, onFocus: warm };
}
