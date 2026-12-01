"use client";
// Synced preferences (phase-09 plan §5.2, §5.4, §7.1 ME-3a/b). The query and the PATCH only: the local-first store
// (`usePrefs`, the 500 ms debounce, the `BroadcastChannel('rc-prefs')` sibling-tab sync and the `prefs:updated`
// version check) is WP-H's `lib/prefs/**`, built on these. Schemas only through the folded `NODE_ENV` literal (see
// ./challenges.ts); other values from the zod-free `@repo/contracts/http/play-paths`.
//
// PATCH rules (§5.4, §7.5): per-leaf last write wins, never 412; mutations share the `prefs` scope so they reach the
// server in order; the answer replaces `qk.prefs()`; a failure keeps the local value and shows nothing (prefs are a
// convenience: `errorUi: "inline"` with no inline UI).
import type { PrefsData, PrefsPatchInput } from "@repo/contracts/http/preferences";
import { PrefsData as PrefsDataSchema } from "@repo/contracts/http/preferences";
import { PREFS_STALE_MS } from "@repo/contracts/http/play-paths";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { qk } from "@/lib/api/keys";

/** The TanStack mutation scope: PATCHes run one at a time, in the order they were made. */
export const PREFS_MUTATION_SCOPE = "prefs";

/** ME-3a. The server answers 304 to a matching ETag; the browser's HTTP cache turns it into the cached 200. */
export async function fetchPrefs(signal?: AbortSignal): Promise<PrefsData> {
  const schema = process.env.NODE_ENV === "production" ? undefined : PrefsDataSchema;
  const { data } = await api(endpoints.prefs, { schema, signal });
  return data as PrefsData;
}

/** ME-3b. */
export async function patchPrefsRequest(body: PrefsPatchInput, signal?: AbortSignal): Promise<PrefsData> {
  const schema = process.env.NODE_ENV === "production" ? undefined : PrefsDataSchema;
  const { data } = await api(endpoints.prefs, { method: "PATCH", body, schema, signal });
  return data as PrefsData;
}

export function prefsQuery() {
  return queryOptions({
    queryKey: qk.prefs(),
    queryFn: ({ signal }): Promise<PrefsData> => fetchPrefs(signal),
    staleTime: PREFS_STALE_MS,
    meta: { object: "your preferences" },
  });
}

/**
 * Whether a `prefs:updated {version}` from the server should refetch this tab's prefs: only when the tab knows an
 * older version (api-perf AP-24), so the device that made the PATCH never refetches its own change.
 */
export function shouldRefetchPrefs(localVersion: number | null | undefined, eventVersion: number): boolean {
  return localVersion === null || localVersion === undefined || localVersion < eventVersion;
}

/** ME-3b, serialised in the `prefs` scope; the answer replaces the cached prefs. */
export function usePatchPrefs() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: PrefsPatchInput) => patchPrefsRequest(body),
    scope: { id: PREFS_MUTATION_SCOPE },
    onSuccess: (data) => {
      queryClient.setQueryData<PrefsData>(qk.prefs(), (current) => (current && current.version > data.version ? current : data));
    },
    meta: { object: "your preferences", verb: "save", errorUi: "inline" },
  });
}
