// route()'s minimum-version step (docs/native R10, 01-http-api.md A1): a native app below the minimum version of its
// platform gets 426 `client_upgrade_required` with `details { minVersion, storeUrl }`, before auth and the limiter.
// Only a request that names itself with `x-rc-client` is looked at, so the web (and every request without the header)
// costs nothing and never changes. Off until a minimum is set (lib/system/client-versions.ts).
import type { EndpointDef } from "@repo/contracts/http/endpoint";
import type { ClientVersions } from "@repo/contracts/http/system";
import { getClientVersions } from "@/lib/system/client-versions";
import { ApiError } from "./api-error";
import { compareVersions, nativeClientOf, type NativeClient } from "./native-client";

/**
 * What an outdated app may still call: the notice (it carries the versions), health, writing to support, the push tap
 * beacon, and removing its own push token on sign-out. Webhook, cron and internal routes are never checked.
 */
export const VERSION_EXEMPT_IDS: ReadonlySet<string> = new Set([
  "system.notice",
  "health.get",
  "healthcheck.get",
  "contact.create",
  "feedback.create",
  "push.clicked",
  "me.pushDevices.delete",
]);

export function isVersionExempt(spec: Pick<EndpointDef, "id" | "auth">): boolean {
  if (spec.auth === "webhook" || spec.auth === "cron" || spec.auth === "internal") return true;
  return VERSION_EXEMPT_IDS.has(spec.id);
}

/** The 426 for this client and these versions, or null (pure). */
export function clientVersionError(client: NativeClient | null, versions: ClientVersions): ApiError | null {
  if (!client) return null;
  const { min, storeUrl } = versions[client.platform];
  if (!min || compareVersions(client.version, min) >= 0) return null;
  return new ApiError("client_upgrade_required", { details: { minVersion: min, storeUrl } });
}

/** route()'s step: reads the versions only for a native client on a checked route. */
export async function clientVersionGate(
  spec: Pick<EndpointDef, "id" | "auth">,
  headers: { get(name: string): string | null },
  versions: () => Promise<ClientVersions> = getClientVersions,
): Promise<ApiError | null> {
  const client = nativeClientOf(headers);
  if (!client || isVersionExempt(spec)) return null;
  return clientVersionError(client, await versions());
}
