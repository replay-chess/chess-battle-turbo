// Client reads and writes of Settings › Account (phase-10 plan §5.1, §5.2 "Settings › Account", "Delete account
// modal"): query options for the §5.1 keys and the mutations' request functions, through `api()` (envelope, error
// reactions). Types only from the contracts: no zod in the bundle (AP-12).
import type { DeleteAccountData, DeletionPreview, ExportStatusDTO, UsernameAvailability, UsernameData } from "@repo/contracts/http/account";
import type { MyProfile } from "@repo/contracts/http/profile";
import { queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { qk } from "@/lib/api/keys";

const MIN = 60_000;

/** ME-6a: the own profile (username, visibility, cooldown); seeded by the Account page's RSC. */
export const myProfileQuery = () =>
  queryOptions({
    queryKey: qk.profile.mine(),
    queryFn: async ({ signal }) => (await api("/api/me/profile", { signal })).data as unknown as MyProfile,
    staleTime: MIN,
    gcTime: 30 * MIN,
  });

export const exportStatusQuery = () =>
  queryOptions({
    queryKey: qk.account.exportStatus(),
    queryFn: async ({ signal }) => (await api("/api/me/export", { signal })).data as unknown as ExportStatusDTO,
    staleTime: 30_000,
    gcTime: 30 * MIN,
  });

/** Fetched on open (`staleTime 0`); the Delete row prefetches it on hover. */
export const deletionPreviewQuery = () =>
  queryOptions({
    queryKey: qk.account.deletionPreview(),
    queryFn: async ({ signal }) => (await api("/api/me/deletion-preview", { signal })).data as unknown as DeletionPreview,
    staleTime: 0,
    gcTime: MIN,
    retry: false,
  });

export const usernameAvailabilityQuery = (u: string, enabled: boolean) =>
  queryOptions({
    queryKey: qk.usernames.availability(u),
    queryFn: async ({ signal }) => (await api("/api/usernames/availability", { signal, query: { u } })).data as unknown as UsernameAvailability,
    staleTime: 15_000,
    gcTime: MIN,
    retry: false,
    enabled,
  });

export async function requestExport(idempotencyKey: string): Promise<ExportStatusDTO> {
  return (await api("/api/me/export", { method: "POST", idempotencyKey })).data as unknown as ExportStatusDTO;
}

export async function changeUsername(username: string): Promise<UsernameData> {
  return (await api("/api/me/username", { method: "PATCH", body: { username } })).data as unknown as UsernameData;
}

export async function setVisibility(visibility: "public" | "private"): Promise<MyProfile> {
  return (await api("/api/me/profile", { method: "PATCH", body: { visibility } })).data as unknown as MyProfile;
}

export async function deleteAccount(confirm: string): Promise<DeleteAccountData> {
  return (await api("/api/me", { method: "DELETE", body: { confirm }, timeoutMs: 35_000 })).data as unknown as DeleteAccountData;
}

/** The ready archive (302 to a 10-minute presigned URL; `private, no-store`). A plain link, never cached. */
export const EXPORT_DOWNLOAD_HREF = "/api/me/export/download";

/** A fresh Idempotency-Key per click. */
export function newIdempotencyKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
