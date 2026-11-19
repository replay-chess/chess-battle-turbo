// Phase 9 redirects (phase-09 plan §7.6; interface-check §0.3). Only the brand-new paths get static rules here:
//   /play/queue           → /play/online       (the queue screen's name in the plan's earlier drafts)
//   /play/friend (no code) → /play?tab=friend   (the Friend tab of the hub; `/play/friend/<code>` is the share page)
// Next passes the incoming query through to the destination (merged after `tab=friend`), so `?opponent=%40martin_k`
// and `?tc=5%2B3` survive. Always 308: these sources never existed, so no browser holds a cached answer for them.
//
// `/queue` and `/challenge/new` keep their legacy pages while `play-hub-v3` is off (flag off = today's site), and a
// next.config rule cannot read flags, so their 308s are page-level `permanentRedirect()`s in `app/(app)/queue/page.tsx`
// and `app/(app)/challenge/new/page.tsx` until the §7.10 deletion PR.

/**
 * Same on every environment (the index passes `env`; these rules do not read it).
 * @returns {import("next/dist/lib/load-custom-routes").Redirect[]}
 */
export function redirects() {
  return [
    { source: "/play/queue", destination: "/play/online", permanent: true },
    { source: "/play/friend", destination: "/play?tab=friend", permanent: true },
  ];
}
