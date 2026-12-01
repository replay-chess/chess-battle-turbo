// Why a route segment's `children` sits in a keyed Fragment under a host element (FIX-1, verify-1 B2/M4/B1: React #418).
//
// A layout's `children` (the page segment) can reach the browser as a lazy RSC row that is still pending when hydration
// gets to it. The host element that lists it (`<div>{children}</div>`) is then the fiber that suspends. The React that
// Next 15.5 vendors (19.2 canary, 2025-08-18) REPLAYS that host fiber when the row arrives during the same hydration
// pass, and the replay claims a DOM node again from the hydration cursor, which already points inside the element: it
// takes the element's own first child as the element and throws "Minified React error #418 (HTML)". Traced on the P11
// e2e build (2026-11-19): `replaySuspendedUnitOfWork` on `div[data-rc-mkt]` with children [div, LAZY, div], then
// `throwOnHydrationMismatch` for `div.contents` with the cursor on its own <header>. It is a timing race (about one load
// in three for a signed-in member on /terms, /help, /contact; also (app) pages through ViewportStage).
//
// In a keyed Fragment the FRAGMENT fiber suspends and is replayed instead, and a fragment claims no DOM node, so the
// cursor stays right. The key matters: an unkeyed fragment that is a host's only child is unwrapped by the reconciler
// (and the RSC renderer drops unkeyed fragments), which would put the lazy straight under the host again.
// lib/react/segment-slot.test.ts keeps every layout that renders a segment under a host element on this rule.
export const SEGMENT_SLOT_KEY = "rc-segment";
