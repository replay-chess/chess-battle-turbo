"use client";
// fix-r16 item 4 (P12 dev tester pass: React #418 on /t/<slug> signed out): the zone of the screens' time labels
// ("Starts at 07:05 your time", "Today 07:05"). A viewer with `User.timeZone` gets it everywhere. Without one (signed
// out, or never set) the label used the formatting side's own zone: the server's (UTC on Vercel) in the HTML, the
// browser's in hydration, so the text differed and React threw #418. Now the server render and hydration both use UTC,
// and the browser's zone takes over right after hydration (one re-render, no mismatch).
import { useSyncExternalStore } from "react";

const noopSubscribe = () => () => undefined;

export function useLabelTimeZone(viewerZone: string | null | undefined): string | undefined {
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (viewerZone) return viewerZone;
  return hydrated ? undefined : "UTC";
}
