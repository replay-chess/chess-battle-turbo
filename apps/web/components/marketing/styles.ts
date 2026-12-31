// Marketing chrome class strings (phase-11 plan §4.0; design boards `.btn-p`, `.btn-s`, `.btn-t`, `.tn-links a`,
// `.lbl`). Plain strings in a server-safe module, so the static header and footer render links styled as the UI kit's
// buttons (components/ui/button.tsx) without shipping the client Button to marketing pages.

const BTN = "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-none text-sm no-underline transition-colors duration-150 [-webkit-tap-highlight-color:transparent]";

/** `.btn-p`: accent fill. */
export const MKT_BTN_PRIMARY = `${BTN} min-h-11 bg-cb-accent px-4.5 font-medium text-cb-accent-fg hover:bg-cb-accent-hover hover:text-cb-accent-fg`;
/** `.btn-s`: outlined surface. */
export const MKT_BTN_SECONDARY = `${BTN} min-h-11 border border-cb-border-strong bg-cb-surface px-3.5 text-cb-text hover:bg-cb-fill hover:text-cb-text`;
/** `.btn-t`: text button. */
export const MKT_BTN_TEXT = `${BTN} min-h-11 bg-transparent px-1 text-cb-text underline underline-offset-3 decoration-current/25 hover:decoration-current`;
/**
 * `.tn-links a`: the top-nav links (Geist Mono, upper case, 0.12em); 44 px tall, and 44 px wide on touch ("Blog" was
 * 32 px wide on iPad: FIX-1, verify-1 UI m4).
 */
export const MKT_NAV_LINK =
  "inline-flex min-h-11 items-center justify-center pointer-coarse:min-w-11 font-mono text-xs font-medium uppercase tracking-[0.12em] text-cb-text-soft no-underline hover:text-cb-text aria-[current=page]:text-cb-text aria-[current=page]:shadow-[inset_0_-2px_0_var(--cb-accent)]";
/** `.lbl`: small upper-case label. */
export const MKT_LABEL = "font-mono text-label font-medium uppercase tracking-[0.12em] text-cb-text-soft";
