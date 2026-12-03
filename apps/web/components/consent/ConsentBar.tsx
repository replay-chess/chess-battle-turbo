"use client";

// ConsentBar (phase-11 plan §4 S21 state `bar`; boards V3CookieConsent, V3iPhoneCookie, V3iPadPCookie; owner WP-G).
// A lazy chunk: ConsentRoot loads it only when the bar is shown.
//
// - `role="region"` named "Cookie consent", not modal; two equal-weight primary buttons ("Reject non-essential",
//   "Accept all") in a two-column grid (380 px on desktop) and the inline "Preferences" text button.
// - Inside the app shell (every size): portalled into the ViewportStage's in-flow row ([data-rc-consent-slot]), drawn
//   as the card on phones and iPad portrait, so the page (and a locked board) shrinks instead of being covered.
// - Elsewhere (marketing, auth, system pages): fixed to the bottom on desktop / iPad landscape, a floating card on phones
//   and iPad portrait (TABBAR_MQ; 12 px / 24 px gutters); both publish the room they take as --consent-h with
//   html[data-rc-consent="bar"], so the page makes room for them (components/consent/consent.css).
// - "Preferences" is an inline text button with a 44 px tap-target hit area (FIX-1, verify-1 UI M4).
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { TABBAR_MQ } from "@/lib/layout/media-queries";
import { useMediaQuery } from "@/components/ui/use-media-query";
import { CONSENT_EST_ATTR } from "@/lib/consent/hint";
import { ConsentBarView, type Placement } from "./ConsentBarView";
import { CONSENT_SLOT_READY_ATTR, CONSENT_SLOT_READY_EVENT } from "./slot-ready";

export { CONSENT_BAR_TEXT } from "./ConsentBarView";

export type ConsentBarProps = {
  onAccept: () => void;
  onReject: () => void;
  onPreferences: () => void;
};


/**
 * The app shell's slot that is actually drawn. The root 404 carries both chromes and hides the one that does not
 * apply (`html[data-rc-nf]`, app/_p11/not-found.p11-on.tsx): a visitor's page holds the member frame's slot under a
 * display:none ancestor, and the bar portalled there had no height (verify-2 UI M1). The slot itself is `empty:hidden`
 * until the bar is in it, so its parent tells whether it is rendered.
 */
export function findRenderedSlot(root: Pick<Document, "querySelectorAll">, opts: { hydrated?: boolean } = {}): HTMLElement | null {
  for (const el of root.querySelectorAll<HTMLElement>("[data-rc-consent-slot]")) {
    const host = el.parentElement;
    if (!host || host.getClientRects().length === 0) continue;
    // A slot whose segment has not hydrated yet is not a portal target: React would find the bar as a node the server
    // never sent (#418; components/consent/ConsentSlotReady.tsx). `hydrated: false` asks for it anyway.
    if (opts.hydrated !== false && !el.hasAttribute(CONSENT_SLOT_READY_ATTR)) continue;
    return el;
  }
  return null;
}

function findSlot(): HTMLElement | null {
  return typeof document === "undefined" ? null : findRenderedSlot(document);
}

/** A drawn slot exists but its segment is still hydrating: the bar waits for it (rendering nothing meanwhile). */
function slotHydrating(): boolean {
  return typeof document !== "undefined" && findRenderedSlot(document) === null && findRenderedSlot(document, { hydrated: false }) !== null;
}

export function ConsentBar({ onAccept, onReject, onPreferences }: ConsentBarProps) {
  const pathname = usePathname();
  const compact = useMediaQuery(TABBAR_MQ);
  // Found on the first render (a client-only chunk: the document is there), so inside the app shell the bar is never
  // drawn "fixed" for one commit first: that commit published a fixed bar's room and the shell's locked page shrank and
  // grew back (verify-2 UI M3, the /home continue board bounce).
  const [slot, setSlot] = useState<HTMLElement | null>(() => findSlot());
  const [waiting, setWaiting] = useState(() => slotHydrating());
  useEffect(() => {
    const ready = () => {
      setSlot(findSlot());
      setWaiting(false);
    };
    window.addEventListener(CONSENT_SLOT_READY_EVENT, ready);
    // The marker may have landed between this component's first render and this effect.
    if (findSlot()) ready();
    return () => window.removeEventListener(CONSENT_SLOT_READY_EVENT, ready);
  }, []);
  const ref = useRef<HTMLDivElement>(null);

  // The app shell's slot comes and goes with client navigations between route groups.
  useEffect(() => {
    setSlot(findSlot());
  }, [pathname]);

  // Inside the app shell the bar is always the stage's in-flow row (a card on phones and iPad portrait), so it never
  // covers a board or a page's last row (FIX-1, verify-1 UI M3 / plan B1: the iPad portrait card over the boards).
  const placement: Placement = slot ? "slot" : compact ? "card" : "fixed";

  // Outside the app shell the fixed bar and the floating card tell the page how much room to leave (padding, the
  // landing hero, one-viewport pages), so neither covers a primary action or the footer (FIX-1, UI M1 / M2): the card's
  // room includes its gutter below.
  useEffect(() => {
    const root = document.documentElement;
    // The pre-paint estimate (lib/consent/hint.ts) is replaced by this bar's own measured room, or, in the app shell's
    // slot (in flow, no fixed room), dropped.
    if (placement === "slot") {
      if (root.hasAttribute(CONSENT_EST_ATTR)) {
        root.removeAttribute(CONSENT_EST_ATTR);
        root.removeAttribute("data-rc-consent");
      }
      return;
    }
    const el = ref.current;
    if (!el) return;
    root.removeAttribute(CONSENT_EST_ATTR);
    // The layout box, not getBoundingClientRect: the entrance animation translates the element for 240 ms.
    const publish = () => {
      const gutter = placement === "card" ? Number.parseFloat(getComputedStyle(el).bottom) || 0 : 0;
      root.style.setProperty("--consent-h", `${Math.ceil(el.offsetHeight + gutter)}px`);
    };
    publish();
    root.setAttribute("data-rc-consent", "bar");
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
    ro?.observe(el);
    window.addEventListener("resize", publish);
    return () => {
      window.removeEventListener("resize", publish);
      ro?.disconnect();
      root.removeAttribute("data-rc-consent");
      root.style.removeProperty("--consent-h");
    };
  }, [placement]);

  const bar = (
    <ConsentBarView
      ref={ref}
      placement={placement}
      compact={compact}
      onAccept={onAccept}
      onReject={onReject}
      onPreferences={onPreferences}
    />
  );

  if (waiting) return null;
  return placement === "slot" && slot ? createPortal(bar, slot) : bar;
}
