// Return targets (phase-11 plan §5.2 S2/S3, §7.1 A2): `qk.returnTarget(path)` → GET /api/return-target?path=<normalised
// pathname> · staleTime 1 h. The pricing banner and checkout activation read it on the client; the auth pages resolve
// it on the server instead (resolveReturnTarget, no request). Clients send the normalised pathname only (query and hash
// dropped), so repeated destinations share one CDN entry. An unsafe or unknown path is a 204: `null`.
import { ReturnTarget } from "@repo/contracts/http/return-target";
import { queryOptions } from "@tanstack/react-query";
import { returnTargetPath, safeReturnPath } from "@/lib/navigation/return-to";
import { api } from "../client";
import { endpoints } from "../endpoints";
import { qk } from "../keys";

const HOUR_MS = 60 * 60_000;

/** The key's path: the safe return path without query and hash, or null (nothing to ask). */
export function returnTargetKeyPath(raw: string | null | undefined): string | null {
  const safe = safeReturnPath(raw);
  return safe ? returnTargetPath(safe) : null;
}

/** Use with `enabled: path !== null`. */
export function returnTargetQuery(path: string | null) {
  const key = path ?? "";
  return queryOptions({
    queryKey: qk.returnTarget(key),
    queryFn: async ({ signal }): Promise<ReturnTarget | null> => {
      // devSchema written inline (lib/api/schema.ts): only then does webpack drop the schema, and zod, from production chunks.
      const schema = process.env.NODE_ENV === "production" ? undefined : ReturnTarget;
      const { data } = await api(`${endpoints.returnTarget}?path=${encodeURIComponent(key)}`, { schema, signal });
      return data ?? null;
    },
    enabled: path !== null,
    staleTime: HOUR_MS,
    gcTime: HOUR_MS,
    refetchOnWindowFocus: false,
    meta: { object: "return-target", errorUi: "inline" },
  });
}
