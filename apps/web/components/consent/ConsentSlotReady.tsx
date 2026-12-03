"use client";
// Marks the stage's consent slot as hydrated (P10 FIX-1, regression reds 12/13: React #418 on /legends and
// /legacy/openings). The bar is a lazy chunk of the root layout; when it loaded before the page segment hydrated, its
// portal put a child into the slot's server-rendered (not yet hydrated) div, and React found a node the server never
// sent. Rendered right after the slot inside the same segment, this effect runs only once that segment has hydrated;
// ConsentBar portals into a slot only after it (`CONSENT_SLOT_READY_ATTR`, the `rc:consent-slot-ready` event).
import { useEffect } from "react";
import { CONSENT_SLOT_READY_ATTR, CONSENT_SLOT_READY_EVENT } from "./slot-ready";

export function ConsentSlotReady() {
  useEffect(() => {
    for (const el of document.querySelectorAll<HTMLElement>("[data-rc-consent-slot]")) el.setAttribute(CONSENT_SLOT_READY_ATTR, "");
    window.dispatchEvent(new Event(CONSENT_SLOT_READY_EVENT));
  }, []);
  return null;
}
