"use client";
// <PrefsProvider> (phase-09 plan §5.3 hub row, §5.4 prefs row): one local-first preferences store for the subtree,
// seeded by the server render (WEB/lib/data/prefs.ts `getPlayPrefs`), and its sync (./sync.ts): the debounced PATCH
// through `usePatchPrefs()` (mutation scope `prefs`), BroadcastChannel('rc-prefs') with sibling tabs, `prefs:updated`
// from the user room (WEB/lib/realtime/handlers/prefs.ts), and an immediate send on `pagehide` or when the tab is
// hidden. No fetch on mount. The v3 hub renders it (WP-D), so nothing here runs while `play-hub-v3` is off.
//
//   <PrefsProvider userRef={viewer.ref} initial={await getPlayPrefs(viewer)}>…</PrefsProvider>
//   const strength = usePlayPref("botStrength"); const setPref = useSetPlayPref(); setPref("botStrength", 1600);
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PrefsData } from "@repo/contracts/http/preferences";
import { prefsQuery, usePatchPrefs } from "@/features/play/api/prefs";
import { qk } from "@/lib/api/keys";
import { subscribePrefsEvents } from "@/lib/realtime/handlers/prefs";
import { getRealtime } from "@/lib/realtime/connection";
import { PrefsContext, browserStorage, createPrefsStore, restorePersisted, type PrefsSeed } from "./store";
import { browserPrefsChannel, createPrefsSync } from "./sync";

export function PrefsProvider({ userRef, initial, children }: { userRef: string; initial: PrefsSeed; children: ReactNode }) {
  const [store] = useState(() => createPrefsStore(userRef, initial));
  const queryClient = useQueryClient();
  const patch = usePatchPrefs();
  const send = useRef(patch.mutateAsync);
  useEffect(() => {
    send.current = patch.mutateAsync;
  });

  useEffect(() => {
    const storage = browserStorage();
    restorePersisted(store, storage);
    const sync = createPrefsSync(store, {
      send: (body) => send.current(body),
      fetch: () => queryClient.fetchQuery({ ...prefsQuery(), staleTime: 0 }),
      channel: browserPrefsChannel,
      storage,
      onServer: (data) => queryClient.setQueryData<PrefsData>(qk.prefs(), (cur) => (cur && cur.version > data.version ? cur : data)),
    });
    const flush = () => void sync.flushNow();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    const rt = getRealtime();
    const stopEvents = rt ? subscribePrefsEvents(rt, sync) : () => undefined;
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      stopEvents();
      flush();
      sync.dispose();
    };
  }, [store, queryClient]);

  return <PrefsContext value={store}>{children}</PrefsContext>;
}
