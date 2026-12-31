"use client";

// The global error page with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan §4 S18; board V3ErrorGlobal `light`, `dark`,
// `reloading`). Owner WP-D. The root layout failed, so nothing it brings can be trusted: no stylesheet, no next/font,
// no `var(--cb-*)`, no DS component. Inline styles and the system font stack only, one inline <style> for the dark
// scheme, the spinner and the focus ring, so the page reads the same with every stylesheet blocked.
//
//   "Reload" → spinner + "Reloading…" → location.reload(). More than 2 mounts within 60 s (a stale service worker
//   serving broken chunks) → "Clear Cached Data and Reload": every SW unregistered, every Cache Storage entry deleted,
//   then reload (lib/errors/route-error.ts). The mono "Event ID …" shows only when Sentry took the report.
//
// Variant point: compiled in place of ./global-error.p11-off.tsx (config/build/p11.mjs).
import { useEffect, useState } from "react";
import { GLOBAL_ERROR_CSS, GlobalErrorView } from "@/components/system/GlobalErrorView";
import {
  captureRouteError,
  clearCachedDataAndReload,
  newEventId,
  noteGlobalErrorMount,
  routeTemplateOf,
  sentryReady,
  sessionStore,
} from "@/lib/errors/route-error";

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export function GlobalErrorPage({ error }: { error: Error & { digest?: string }; reset: () => void }) {
  const [busy, setBusy] = useState(false);
  const [clear, setClear] = useState(false);
  const [eventId, setEventId] = useState<string | null>(null);

  useEffect(() => {
    setClear(noteGlobalErrorMount(sessionStore(), Date.now()));
    const id = newEventId();
    captureRouteError(error, { boundary: "global", eventId: id, route: routeTemplateOf(window.location.pathname) });
    // Shown only when the SDK is there to have taken it (it may load a moment later: check once more).
    if (sentryReady()) setEventId(id);
    else {
      const t = window.setTimeout(() => {
        if (sentryReady()) setEventId(id);
      }, 1_500);
      return () => window.clearTimeout(t);
    }
  }, [error]);

  return (
    <html lang="en">
      <head>
        <meta name="robots" content="noindex" />
        <title>ReplayChess Couldn’t Load</title>
        <style dangerouslySetInnerHTML={{ __html: GLOBAL_ERROR_CSS }} />
      </head>
      <body>
        <GlobalErrorView
          busy={busy}
          clear={clear}
          eventId={eventId}
          onReload={() => {
            if (busy) return;
            setBusy(true);
            if (clear) void clearCachedDataAndReload();
            else window.location.reload();
          }}
        />
        <noscript>
          <p style={{ textAlign: "center", fontFamily: FONT }}>
            <a href="">Reload</a>
          </p>
        </noscript>
      </body>
    </html>
  );
}
