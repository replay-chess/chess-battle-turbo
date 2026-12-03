"use client";
// The channel table "Notify me about × Push × Email" (phase-10 plan §4.10 "Rows"; board V4SettingsNotifications `.ntbl`):
// one row per channel (the two tournament rows only under P12's `tournaments-v3`, tournament-rows.ts), a switch per
// medium named "{row} by push" / "{row} by email". Push switches are aria-disabled with the banner's reason unless
// this browser is enabled, and read off then (the board's `p && pushOk`). Each change writes the synced preference
// leaf `notifications.channels.<key>.<medium>` (one PATCH per flush, lib/prefs) and `notification_channel_changed`.
// `#tournament_new` deep links scroll the row into view inside the ScrollRegion and focus its push switch.
import { useEffect } from "react";
import type { ChannelKey } from "@repo/contracts/http/notifications.plain";
import { Switch } from "@/components/ui/switch";
import { usePrefs, useSetPref } from "@/lib/prefs/store";
import { trackSettings } from "@/features/settings/telemetry";
import { PUSH_BANNER_TEXT_ID } from "./PushBanner";
import { visibleChannelKeys } from "./tournament-rows";

export const CHANNEL_COPY: Readonly<Record<ChannelKey, { label: string; description: string }>> = {
  challenge: { label: "Challenges from friends", description: "When a friend accepts your challenge link" },
  tournament_start: { label: "Tournament starting", description: "Five minutes before a tournament you joined" },
  tournament_new: { label: "New tournaments", description: "When a new arena is announced" },
  review_ready: { label: "Your review is ready", description: "The coach finished a long game" },
  mistakes_due: { label: "Mistakes due today", description: "At your reminder time" },
  weekly_progress: { label: "Weekly progress", description: "Sunday summary of your games" },
  product_news: { label: "Product news", description: "New legends and features, about once a month" },
};

type Medium = "push" | "email";

export function ChannelTable({ pushUsable, tournaments }: { pushUsable: boolean; tournaments: boolean }) {
  const channels = usePrefs((p) => p.notifications.channels);
  const set = useSetPref();
  const keys = visibleChannelKeys(tournaments);

  useEffect(() => {
    if (window.location.hash !== "#tournament_new") return;
    const row = document.getElementById("tournament_new");
    if (!row) return;
    row.scrollIntoView({ block: "center" });
    row.querySelector<HTMLElement>("[role=switch]")?.focus({ preventScroll: true });
  }, []);

  const change = (key: ChannelKey, medium: Medium, on: boolean) => {
    set(`notifications.channels.${key}.${medium}`, on);
    trackSettings("notification_channel_changed", { kind: key, channel: medium, on });
  };

  return (
    <div
      role="table"
      aria-label="Notification channels"
      className="mt-2 grid grid-cols-[minmax(0,1fr)_64px_64px] items-center gap-x-2"
      data-testid="channel-table"
    >
      <div role="row" className="contents">
        <span role="columnheader" className="py-2 text-left font-mono text-label tracking-label text-cb-text-soft uppercase">
          Notify me about
        </span>
        <span role="columnheader" className="py-2 text-center font-mono text-label tracking-label text-cb-text-soft uppercase">
          Push
        </span>
        <span role="columnheader" className="py-2 text-center font-mono text-label tracking-label text-cb-text-soft uppercase">
          Email
        </span>
      </div>
      {keys.map((key) => {
        const copy = CHANNEL_COPY[key];
        const value = channels[key] ?? { push: false, email: false };
        const cell = "flex min-h-14 items-center justify-center border-b border-cb-border-subtle";
        return (
          <div role="row" key={key} id={key} className="contents" data-testid={`channel-row-${key}`}>
            <span role="cell" className="flex min-h-14 flex-col justify-center border-b border-cb-border-subtle py-1.5 leading-[1.35]">
              <span className="font-medium text-cb-text">{copy.label}</span>
              <span className="text-ui text-cb-text-soft">{copy.description}</span>
            </span>
            <span role="cell" className={cell}>
              <Switch
                checked={pushUsable && value.push}
                aria-label={`${copy.label} by push`}
                aria-disabled={pushUsable ? undefined : true}
                aria-describedby={pushUsable ? undefined : PUSH_BANNER_TEXT_ID}
                className={pushUsable ? undefined : "cursor-not-allowed opacity-45"}
                onCheckedChange={(on) => {
                  if (pushUsable) change(key, "push", on);
                }}
                data-testid={`channel-${key}-push`}
              />
            </span>
            <span role="cell" className={cell}>
              <Switch
                checked={value.email}
                aria-label={`${copy.label} by email`}
                onCheckedChange={(on) => change(key, "email", on)}
                data-testid={`channel-${key}-email`}
              />
            </span>
          </div>
        );
      })}
    </div>
  );
}
