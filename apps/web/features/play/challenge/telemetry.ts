// Challenge client telemetry (phase-09 plan §10.1). Types only from `@repo/analytics` (zod never reaches the bundle);
// the e2e sink validates the captured events against the schemas. Codes are never sent: `code_hash` is the first 8 hex
// characters of the code's sha256 (§10, §11.3). Never throws.
import type { EventProps, PlayClientEventName } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";

export function trackChallenge<N extends PlayClientEventName>(name: N, props: EventProps<N>): void {
  try {
    pushToTelemetrySink(name, props as Record<string, unknown>);
    if (typeof window === "undefined") return;
    const p = window.location.pathname;
    if (p === "/dev" || p.startsWith("/dev/")) return;
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks the page.
  }
}

/** First 8 hex characters of sha256(code). */
export async function codeHash(code: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)));
  return Array.from(bytes.slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");
}
