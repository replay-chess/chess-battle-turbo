"use client";
// Shared-position reads and writes (phase-09 plan §5.2, §5.4, §5.6, §7.1 SP-1…3, §8.10). Keys from `qk.shares` only;
// paths from the endpoint registry. Schemas only through the folded `NODE_ENV` literal (see ./challenges.ts); other
// values from the zod-free `@repo/contracts/http/play-paths`.
//
// - Create (SP-1) from the Share Position dialog: an `Idempotency-Key` per option hash in sessionStorage
//   (`rc:idem:share:<hash>`), forgotten on success; the dialog shows the link from the answer.
// - Revoke (SP-3) is optimistic: the owner's view turns `not_found` at once (the cached projection becomes `null`) and
//   rolls back with the toast "Couldn't stop sharing. Try again." on any error.
import { fillPath } from "@repo/contracts/http/endpoint";
import type { SharePositionCreateData, SharePositionCreateInput, SharePublic } from "@repo/contracts/http/position-share";
import {
  SharePositionCreateData as SharePositionCreateSchema,
  SharePublic as SharePublicSchema,
} from "@repo/contracts/http/position-share";
import { POSITION_SHARE_STALE_MS } from "@repo/contracts/http/play-paths";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { ApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import { forgetOptionIdempotencyKey, optionIdempotencyKey } from "./challenges";

export const STOP_SHARING_FAILED_TEXT = "Couldn't stop sharing. Try again.";
export const STOP_SHARING_DONE_TEXT = "Link stopped working.";

const sharePath = (code: string) => fillPath(endpoints.sharedPosition, { code });

/** SP-2: the public projection (CDN 1 h, purged on revoke). */
export async function fetchSharedPosition(code: string, signal?: AbortSignal): Promise<SharePublic> {
  const schema = process.env.NODE_ENV === "production" ? undefined : SharePublicSchema;
  const { data } = await api(sharePath(code), { schema, signal });
  return data as SharePublic;
}

/** SP-1 with the given key; one silent retry on 409 `in_flight` (same key). */
export async function createPositionShareRequest(body: SharePositionCreateInput, idempotencyKey: string): Promise<SharePositionCreateData> {
  const schema = process.env.NODE_ENV === "production" ? undefined : SharePositionCreateSchema;
  const send = () => api(endpoints.sharedPositions, { method: "POST", body, idempotencyKey, schema });
  try {
    return (await send()).data as SharePositionCreateData;
  } catch (err) {
    if (!(err instanceof ApiError) || err.code !== "in_flight") throw err;
    await new Promise((resolve) => setTimeout(resolve, (err.retryAfterSec ?? 2) * 1000));
    return (await send()).data as SharePositionCreateData;
  }
}

/** SP-3 (204; a repeat is 204 too). */
export async function revokePositionShareRequest(code: string): Promise<void> {
  await api(sharePath(code), { method: "DELETE" });
}

/** SP-2 in the cache (`null` = not available: unknown, revoked, or just stopped by its owner). */
export function shareQuery(code: string) {
  return queryOptions({
    queryKey: qk.shares.detail(code),
    queryFn: ({ signal }): Promise<SharePublic | null> => fetchSharedPosition(code, signal),
    staleTime: POSITION_SHARE_STALE_MS,
    refetchOnWindowFocus: false,
    meta: { object: "the shared position" },
  });
}

/** SP-1 from the Share Position dialog (review moment, compare view, practice and legend positions). */
export function useCreatePositionShare() {
  return useMutation({
    mutationFn: (body: SharePositionCreateInput) => createPositionShareRequest(body, optionIdempotencyKey("share", body)),
    onSuccess: (_data, body) => forgetOptionIdempotencyKey("share", body),
    meta: { object: "the share link", verb: "create", errorUi: "inline" },
  });
}

/** SP-3 with an optimistic `not_found` (the cached projection becomes `null`) and a rollback + toast on error. */
export function useRevokeShare(code: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => revokePositionShareRequest(code),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: qk.shares.detail(code), exact: true });
      const previous = queryClient.getQueryData<SharePublic | null>(qk.shares.detail(code));
      queryClient.setQueryData<SharePublic | null>(qk.shares.detail(code), null);
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous === undefined) queryClient.removeQueries({ queryKey: qk.shares.detail(code), exact: true });
      else queryClient.setQueryData<SharePublic | null>(qk.shares.detail(code), context.previous);
      toast.error(STOP_SHARING_FAILED_TEXT);
    },
    onSuccess: () => toast(STOP_SHARING_DONE_TEXT),
    meta: { object: "the share link", verb: "stop", errorUi: "inline" },
  });
}
