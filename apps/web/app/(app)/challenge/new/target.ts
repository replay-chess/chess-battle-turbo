// Where the legacy `/challenge/new` link goes with `play-hub-v3` on (phase-09 plan §7.6): the hub's Friend tab, with
// the incoming query kept after `tab=friend` (as Next does for a next.config redirect), so `?opponent=%40martin_k`
// survives; the hub's own parser validates every value (`hub-state.ts`). Pure; `page.tsx` permanentRedirect()s (308).
export type SearchParamsRecord = Readonly<Record<string, string | string[] | undefined>>;

export function challengeNewTargetOf(searchParams: SearchParamsRecord): string {
  const query = new URLSearchParams({ tab: "friend" });
  for (const [key, value] of Object.entries(searchParams)) {
    if (key === "tab" || value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) query.append(key, v);
  }
  return `/play?${query.toString()}`;
}
