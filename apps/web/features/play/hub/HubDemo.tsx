"use client";
// `/dev/ui/play/hub` only: the hub on fixture props inside a preferences store with no sync (no PATCH, no channel, no
// socket), so a demo click never writes a member's preferences.
import { useState } from "react";
import { createPrefsStore, PrefsContext } from "@/lib/prefs/store";
import type { HubInitial } from "./hub-data";
import { PlayHub, type HubDemo as HubDemoState } from "./PlayHub";

export function HubDemo({ initial, demo }: { initial: HubInitial; demo: HubDemoState }) {
  const [store] = useState(() => createPrefsStore("demo-knight-owl", initial.prefs));
  return (
    <PrefsContext value={store}>
      <PlayHub initial={initial} demo={demo} />
    </PrefsContext>
  );
}
