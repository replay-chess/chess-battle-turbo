"use client";

// The viewer from the query cache, without creating or fetching `qk.me()` (FIX-1). For islands that only want the
// viewer when a page already has it: on (app) pages the layout seeds it; elsewhere (a /dev demo, a signed-out visitor)
// it stays undefined. A `useMe()` there both put an empty `qk.me()` entry in front of the (app) layout's
// HydrationBoundary (so the seed landed only in an effect and UserSync fetched GET /api/me on every first paint:
// verify-1 plan M1) and, for a signed-out visitor, fetched GET /api/me, whose 401 opened "You've Been Signed Out" on
// the review demo (regression r1 review-moments.demo).
import { useContext, useSyncExternalStore } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import type { MeData } from "@repo/contracts/http/me";
import { qk } from "@/lib/api/keys";
import { subscribeDeferred } from "@/lib/flags/client";

const noopUnsubscribe = () => {};

export function useCachedMe(): MeData | undefined {
  const client = useContext(QueryClientContext);
  const subscribe = (onChange: () => void) => (client ? subscribeDeferred(client, onChange) : noopUnsubscribe);
  const read = () => client?.getQueryData<MeData>(qk.me());
  // Server and hydration read the same cache (the seeded one where a layout seeds it), as useFlag does, so a reader
  // has the viewer on its first render.
  return useSyncExternalStore(subscribe, read, read);
}
