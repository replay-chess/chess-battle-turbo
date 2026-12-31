// The global error page's view (phase-11 plan §4 S18; board V3ErrorGlobal `light`, `dark`, `reloading`), used by
// app/_p11/global-error.p11-on.tsx and the dev demo. Inline styles and the system font stack only, and one inline
// <style> (GLOBAL_ERROR_CSS, rendered by the page in its <head>) for the dark scheme, the spinner and the focus ring:
// it reads the same with every stylesheet blocked. No hooks, no "use client": the client page passes the handler, the
// server demo renders it as is. Owner WP-D.
import { shortEventId } from "@/lib/errors/route-error";

export const GLOBAL_ERROR_COPY = {
  wordmark: "ReplayChess",
  h1: "ReplayChess Couldn’t Load",
  body: "Something failed before the page could start. Reloading usually fixes it. Your games and progress are safe.",
  reload: "Reload",
  reloading: "Reloading…",
  clear: "Clear Cached Data and Reload",
  help: "Help center",
} as const;

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const SERIF = "Georgia, 'Times New Roman', serif";
const MONO = "ui-monospace, Menlo, Consolas, monospace";

/** Light by default; the OS dark scheme turns it black (the board's `dark` state). The dev demo forces one scheme. */
export const GLOBAL_ERROR_CSS = `
html,body{margin:0;height:100%}
.ge{background:#faf9f6;color:#1a1a1a}
.ge-soft{color:rgba(0,0,0,0.65)}
.ge-rule{border-top:1px solid rgba(0,0,0,0.12)}
.ge-btn{background:#3d3229;color:#ffffff}
.ge-link{color:#1a1a1a}
.ge :focus-visible{outline:2px solid #1a1a1a;outline-offset:2px}
@media (prefers-color-scheme:dark){
.ge:not([data-scheme=light]){background:#000000;color:#ffffff}
.ge:not([data-scheme=light]) .ge-soft{color:rgba(255,255,255,0.72)}
.ge:not([data-scheme=light]) .ge-rule{border-top-color:rgba(255,255,255,0.18)}
.ge:not([data-scheme=light]) .ge-btn{background:#ffffff;color:#000000}
.ge:not([data-scheme=light]) .ge-link{color:#ffffff}
.ge:not([data-scheme=light]) :focus-visible{outline-color:#ffffff}
}
/* forced schemes (the dev demo) */
.ge[data-scheme=dark]{background:#000000;color:#ffffff}
.ge[data-scheme=dark] .ge-soft{color:rgba(255,255,255,0.72)}
.ge[data-scheme=dark] .ge-rule{border-top-color:rgba(255,255,255,0.18)}
.ge[data-scheme=dark] .ge-btn{background:#ffffff;color:#000000}
.ge[data-scheme=dark] .ge-link{color:#ffffff}
.ge[data-scheme=dark] :focus-visible{outline-color:#ffffff}
@keyframes rcspin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.ge-spin{animation:none!important}}
`;

export type GlobalErrorViewProps = {
  busy: boolean;
  clear: boolean;
  eventId: string | null;
  onReload?: () => void;
  /** The dev demo's forced scheme; the page itself follows the OS. */
  scheme?: "auto" | "light" | "dark";
};

/** Presentational (the dev route shows it in an iframe-free demo). */
export function GlobalErrorView({ busy, clear, eventId, onReload, scheme = "auto" }: GlobalErrorViewProps) {
  return (
    <div
      className="ge"
      data-scheme={scheme === "auto" ? undefined : scheme}
      data-testid="global-error"
      style={{ minHeight: "100vh", height: "100dvh", boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, fontFamily: FONT, fontSize: 15, lineHeight: 1.5 }}
    >
      <main style={{ width: "100%", maxWidth: 480, display: "flex", flexDirection: "column", gap: 16 }}>
        <span style={{ fontFamily: SERIF, fontSize: 22 }}>{GLOBAL_ERROR_COPY.wordmark}</span>
        <h1 style={{ margin: 0, fontFamily: SERIF, fontWeight: 400, fontSize: 44, lineHeight: 1.05 }}>{GLOBAL_ERROR_COPY.h1}</h1>
        <p className="ge-soft" style={{ margin: 0 }}>
          {GLOBAL_ERROR_COPY.body}
        </p>
        <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <button
            type="button"
            className="ge-btn"
            onClick={onReload}
            aria-disabled={busy || undefined}
            data-testid="global-error-reload"
            style={{ minHeight: 44, padding: "0 20px", border: 0, font: `500 15px ${FONT}`, cursor: busy ? "default" : "pointer", display: "inline-flex", alignItems: "center", gap: 8 }}
          >
            {busy ? (
              <span
                aria-hidden="true"
                className="ge-spin"
                style={{ width: 14, height: 14, boxSizing: "border-box", border: "2px solid currentColor", borderRightColor: "transparent", borderRadius: 9999, display: "inline-block", animation: "rcspin .8s linear infinite" }}
              />
            ) : null}
            {busy ? GLOBAL_ERROR_COPY.reloading : clear ? GLOBAL_ERROR_COPY.clear : GLOBAL_ERROR_COPY.reload}
          </button>
          <a href="/help" className="ge-link" style={{ minHeight: 44, display: "inline-flex", alignItems: "center" }}>
            {GLOBAL_ERROR_COPY.help}
          </a>
        </div>
        {eventId ? (
          <p className="ge-soft ge-rule" data-testid="global-error-event" style={{ margin: 0, paddingTop: 12, font: `13px ${MONO}` }}>
            Event ID {shortEventId(eventId)}
          </p>
        ) : null}
      </main>
    </div>
  );
}
