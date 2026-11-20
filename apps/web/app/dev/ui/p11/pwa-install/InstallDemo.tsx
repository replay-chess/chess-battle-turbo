"use client";

// The S22 states over the real app shell (demo user). The buttons move between states as on the boards: Install →
// installing → installed (2 s), Not now → snoozed, Got it / Not now → dismissed; the toasts are the app's own (sonner);
// `gone` shows nothing but a "Show the prompt again" control (a board-demo control, never in the product).
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ui/toast";
import { InstallCard } from "@/components/pwa/InstallCard";
import { InstallPopover } from "@/components/pwa/InstallPopover";
import { IosInstallSheet } from "@/components/pwa/IosInstallSheet";
import { INSTALL_COPY } from "@/components/pwa/install-copy";

export type InstallDemoPlatform = "chromium" | "android" | "ios" | "ipad";
export type InstallDemoState = "prompt" | "installing" | "installed" | "snoozed" | "gone" | "steps" | "dismissed";

const DEMO_HOST = "playchess.tech";

export function InstallDemo({
  platform,
  initial,
  step,
  auto,
}: {
  platform: InstallDemoPlatform;
  initial: InstallDemoState;
  step: 1 | 2 | 3;
  auto: boolean;
}) {
  const [state, setState] = useState<InstallDemoState>(initial);
  const ios = platform === "ios" || platform === "ipad";

  useEffect(() => {
    if (state === "installing") {
      const t = window.setTimeout(() => setState("installed"), 2000);
      return () => window.clearTimeout(t);
    }
    if (state === "installed" || state === "snoozed" || state === "dismissed") {
      const text = state === "installed" ? INSTALL_COPY.installed : state === "snoozed" ? INSTALL_COPY.snoozed : INSTALL_COPY.iosDismissed;
      if (state === "installed") notify.success(text, { id: "pwa-install-demo" });
      else notify.info(text, { id: "pwa-install-demo" });
      const t = window.setTimeout(() => setState("gone"), 5000);
      return () => window.clearTimeout(t);
    }
  }, [state]);

  if (state === "gone" || state === "installed" || state === "snoozed" || state === "dismissed") {
    if (state !== "gone") return null;
    return (
      <Button
        variant="secondary"
        size="sm"
        className="fixed right-3 bottom-4 z-(--cb-z-popover) tabbar:bottom-[calc(var(--rc-bottom-bar,56px)+var(--safe-bottom,0px)+12px)]"
        onClick={() => setState(ios ? "steps" : "prompt")}
      >
        {ios ? "Show the steps again" : "Show the prompt again"}
      </Button>
    );
  }

  if (platform === "ios") {
    return <IosInstallSheet initialStep={step} autoAdvance={auto} onGotIt={() => setState("dismissed")} onNotNow={() => setState("dismissed")} />;
  }
  if (platform === "ipad") {
    return (
      <InstallPopover
        variant="ipad"
        autoFocus={false}
        initialStep={step}
        autoAdvance={auto}
        onGotIt={() => setState("dismissed")}
        onNotNow={() => setState("dismissed")}
      />
    );
  }
  const body = {
    state: state === "installing" ? ("installing" as const) : ("prompt" as const),
    host: DEMO_HOST,
    autoFocus: false,
    onInstall: () => setState("installing"),
    onNotNow: () => setState("snoozed"),
  };
  return platform === "android" ? <InstallCard {...body} /> : <InstallPopover variant="chromium" {...body} />;
}
