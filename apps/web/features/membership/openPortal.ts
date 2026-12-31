// "Manage billing" (phase-10 plan §5.2): open a blank tab synchronously inside the click (popup blockers allow only
// that), then ask `POST /api/billing/portal` for the session URL and point the tab at it; on failure the tab is
// closed and the caller shows a toast. The opener is cut (`opener = null`) before the provider page loads.
import { markLeaving } from "@/lib/analytics/posthog-client";
import { portalLink } from "./data";

export type PortalWindow = Pick<Window, "close"> & { location: { href: string }; opener: unknown };

export async function openPortal(
  open: () => PortalWindow | null = () => window.open("about:blank", "_blank"),
  fetchLink: () => Promise<{ url: string }> = portalLink,
): Promise<"opened" | "blocked" | "failed"> {
  const w = open();
  if (w) {
    try {
      w.opener = null;
    } catch {
      // A cross-origin window may refuse the write; it carries no opener then anyway.
    }
  }
  try {
    const { url } = await fetchLink();
    if (!w) {
      markLeaving(); // fix-r29: billing_portal_opened leaves before the page does
      window.location.assign(url);
      return "blocked";
    }
    w.location.href = url;
    return "opened";
  } catch {
    w?.close();
    return "failed";
  }
}
