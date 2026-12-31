"use client";

// The static marketing pages' one telemetry island (phase-11 plan §10.1 marketing events): the page's `*_viewed` event
// once on mount, and its CTA clicks through one delegated listener on elements carrying `data-mkt-cta="<id>"`, so
// the links themselves stay server-rendered (no client component per link). Events go through track() (WP-G): nothing
// is recorded before analytics consent, and the closed property sets of @repo/analytics apply. Renders nothing.
import { useEffect } from "react";
import type { EventProps, P11ClientEventName } from "@repo/analytics";
import { track } from "@/lib/analytics/track";

type ViewEvent = { [N in P11ClientEventName]: { name: N; props: EventProps<N> } }[P11ClientEventName];

export function PageTelemetry({
  view,
  cta,
  demo = false,
}: {
  view: ViewEvent;
  /** The click event for `[data-mkt-cta]` elements; `prop` is the property that receives the attribute's value. */
  cta?: "about_cta_clicked";
  demo?: boolean;
}) {
  const viewKey = JSON.stringify(view);
  useEffect(() => {
    const v = JSON.parse(viewKey) as ViewEvent;
    track(v.name, v.props as never, { demo });
  }, [viewKey, demo]);

  useEffect(() => {
    if (!cta) return;
    const onClick = (e: MouseEvent) => {
      const el = (e.target as Element | null)?.closest?.("[data-mkt-cta]");
      const id = el?.getAttribute("data-mkt-cta");
      if (id) track(cta, { cta: id }, { demo });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [cta, demo]);

  return null;
}
