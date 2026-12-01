// Where the legacy `/queue` link goes with `play-hub-v3` on (phase-09 plan §3.1, §7.6): the legacy query
// `?time=<seconds>&increment=<seconds>&legend=<ref>` becomes the queue screen's `?tc=<minutes>+<increment>&pos=legend|start`.
// Pure, so it is unit-tested; `page.tsx` hands the result to permanentRedirect() (308).
//
// The queue screen accepts only the nine presets (`TC_PRESET_KEYS`) and sends anything else back to the hub, so a
// time control outside them (or no time control: the legacy page defaulted to 5+5, not a preset) goes straight to the
// hub's Online tab in one hop instead of two. A legacy `legend` reference names a legend game the v3 queue does not
// take: v3 searches start from the position of the day, so only "a legend start" survives, as `pos=legend`.
import { TC_PRESET_KEYS, type TcPreset } from "@repo/contracts/http/preferences";

export type SearchParamsRecord = Readonly<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function wholeSeconds(value: string | undefined): number | null {
  if (value === undefined || !/^\d{1,5}$/.test(value.trim())) return null;
  return Number(value.trim());
}

/** The preset a legacy `time` / `increment` pair names, or null (not whole minutes, or not one of the nine). */
export function presetOfLegacy(time: string | undefined, increment: string | undefined): TcPreset | null {
  const t = wholeSeconds(time);
  const inc = wholeSeconds(increment);
  if (t === null || inc === null || t === 0 || t % 60 !== 0) return null;
  const key = `${t / 60}+${inc}`;
  return (TC_PRESET_KEYS as readonly string[]).includes(key) ? (key as TcPreset) : null;
}

/** `/queue?…` → `/play/online?tc=…&pos=…` (a preset) or `/play?tab=online&pos=…` (anything else). */
export function queueTargetOf(searchParams: SearchParamsRecord): string {
  const pos = first(searchParams.legend)?.trim() ? "legend" : "start";
  const tc = presetOfLegacy(first(searchParams.time), first(searchParams.increment));
  if (tc) return `/play/online?${new URLSearchParams({ tc, pos }).toString()}`;
  return `/play?${new URLSearchParams({ tab: "online", pos }).toString()}`;
}
