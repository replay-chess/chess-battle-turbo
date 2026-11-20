"use client";

// "Play vs bot offline" (phase-11 plan §2.4, C-10; board V3Queue `offline`): the row P9 mounts in its queue's offline
// state, and the /offline page's "Play vs bot" row. Shown only when the engine has loaded on this device for the
// member (IndexedDB `u:<ref>:engine:ready`, written by EngineProvider) and a bot game can be played offline in this
// build (lib/offline/offline-bot.ts, Q15); otherwise it renders nothing (D12: rows with missing data are hidden).
import { useEffect, useState } from "react";
import { Bot } from "lucide-react";
import { OfflineLinkRow } from "@/components/system/OfflineRows";
import { readCurrentUser, readSnapshot } from "@/lib/offline/idb";
import { OFFLINE_BOT_HREF, OFFLINE_BOT_PLAYABLE } from "@/lib/offline/offline-bot";

export const PLAY_VS_BOT_COPY = { title: "Play vs bot", sub: "The engine runs on this device", queue: "Play vs bot offline" } as const;

/** True once the member's engine has loaded on this device (and offline bot games exist in this build). */
export function useEngineReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!OFFLINE_BOT_PLAYABLE) return;
    let live = true;
    void readCurrentUser()
      .then((ref) => (ref ? readSnapshot(ref, "engine:ready") : null))
      .then((s) => {
        if (live) setReady(s !== null);
      });
    return () => {
      live = false;
    };
  }, []);
  return ready;
}

export function PlayVsBotOfflineRow({
  variant = "queue",
  ready,
  onOpen,
}: {
  /** "queue": P9's one-line CTA ("Play vs bot offline"); "offline": the /offline list row ("Play vs bot"). */
  variant?: "queue" | "offline";
  /** The /offline page passes what it read; P9's queue leaves it to the hook. */
  ready?: boolean;
  onOpen?: () => void;
}) {
  const hookReady = useEngineReady();
  if (!OFFLINE_BOT_PLAYABLE || !(ready ?? hookReady)) return null;
  return (
    <OfflineLinkRow
      href={OFFLINE_BOT_HREF}
      icon={<Bot />}
      title={variant === "queue" ? PLAY_VS_BOT_COPY.queue : PLAY_VS_BOT_COPY.title}
      sub={PLAY_VS_BOT_COPY.sub}
      testId="offline-row-bot"
      onOpen={onOpen}
    />
  );
}
