"use client";

// The required banner's destination ("you'll come back to Play · Kasparov vs Topalov after", plan S2 `required`):
// `qk.returnTarget(path)` → GET /api/return-target (CDN-cached 1 h; plan §5.2 S2/S3), through WP-C's query options
// (`lib/api/queries/return-target.ts`: one key, one endpoint, `ReturnTarget | null`). Until the answer arrives, when it
// is 204 (unknown or unsafe path) and when it fails, the section name from the activation copy (`destinationLabel`) is
// shown, so the banner never waits on the network.
import type { DESTINATION_KINDS } from "@repo/analytics";
import type { ReturnTarget } from "@repo/contracts/http/return-target";
import { useQuery } from "@tanstack/react-query";
import { returnTargetKeyPath, returnTargetQuery } from "@/lib/api/queries/return-target";
import { destinationLabel } from "@/lib/billing/activation-copy";

type DestinationKind = (typeof DESTINATION_KINDS)[number];

const VERB: Record<ReturnTarget["verb"], string> = { play: "Play", open: "Open", review: "Review", join: "Join" };

/** "Play · Kasparov vs Topalov" for catalogue targets, the plain label for fixed pages. */
export function returnTargetLabel(t: ReturnTarget): string {
  return t.kind === "page" ? t.label : `${VERB[t.verb]} · ${t.label}`;
}

export function useReturnLabel(redirectUrl: string | null): { label: string | null; kind: DestinationKind; resolved: boolean } {
  const path = returnTargetKeyPath(redirectUrl);
  const q = useQuery({ ...returnTargetQuery(path), retry: false });
  if (!redirectUrl) return { label: null, kind: "none", resolved: true };
  // A path the return-target allow-list refuses is never asked for: the section name stands (as for a 204).
  if (!path) return { label: destinationLabel(redirectUrl), kind: "page", resolved: true };
  if (q.data) return { label: returnTargetLabel(q.data), kind: q.data.kind, resolved: true };
  return { label: destinationLabel(redirectUrl), kind: "page", resolved: !q.isPending };
}
