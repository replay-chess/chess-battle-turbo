"use client";
// The one rule for a primary action on a server-rendered page (fix-r5 F13; staging 2026-12-16: a click on Create
// Challenge Link right after the Friend tab loaded did nothing, no POST, and the second click worked): until React has
// hydrated the page, the server's button is markup with no handler, so a click on it is lost without a word. Such a
// button renders disabled with the pending look (`aria-busy`) on the server and in the first client render, and turns
// live once hydrated; a tap that comes too early is never silently dropped. (Links and plain forms work without it.)
import { useSyncExternalStore } from "react";

const noopSubscribe = () => () => undefined;

/** false on the server and in the hydration render, true from then on (no effect, no extra render). */
export function useHydrated(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}
