"use client";

// InstallPromptRoot (phase-11 plan §4 S22, §8.7, D14; owner WP-H): the install popover/card/iOS steps, mounted in the
// `(app)` layout only (members; marketing pages show none) through app/_p11/app-pwa.pwa-on.tsx, so builds with
// NEXT_PUBLIC_PWA_V3 off never compile it.
//
// - Counts this browser session as a visit (rc:visits:v1) and, when §8.7 allows (second visit or first finished game,
//   not snoozed, not installed, a platform that can install, not an in-app browser), requests the `pwa_install` overlay
//   itself (`source: "auto"`). The explicit entry points request it through `openInstallPrompt({ source })`.
// - The overlay store (lib/overlays/store.ts, §8.6) says when it may show: never on a board route, never beside the
//   renew sheet, an unanswered cookie choice or the update card. While "deferred" nothing renders and the request stays.
// - Shown: desktop Chromium → InstallPopover; Android → InstallCard; iPhone Safari → IosInstallSheet; iPad Safari →
//   InstallPopover `ipad`. The prompts are lazy chunks (§9.2 item 9): this file and lib/pwa stay small in the layout.
// - Install → Chromium's dialog (`installing`); accepted → released, then the "installed" toast on `appinstalled`;
//   dismissed (in Chromium's dialog) or Not now / Esc → snoozed 14 days + "We’ll ask again in 14 days."; iOS Got it /
//   Not now → snoozed 14 days + IOS_DISMISSED_TOAST (install-copy.ts: the Settings line once P10's row exists).
// - Telemetry (§10.1): `pwa_prompt_shown` once per request, `pwa_install_result`, `pwa_installed` (lib/pwa/usePwaInstall).
//
// Final exports: `InstallPromptRoot` (no props) and `openInstallPrompt({ source })` (re-exported from the light
// ./open-install-prompt.ts).
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { notify } from "@/components/ui/toast";
import { track } from "@/lib/analytics/track";
import { overlays, useOverlayPresentation, useOverlayStore } from "@/lib/overlays/store";
import {
  countVisit,
  installEligibility,
  readDismissed,
  safeStorage,
  snoozeInstall,
  triggerFor,
} from "@/lib/pwa/install-eligibility";
import { promptInstall, usePwaInstall } from "@/lib/pwa/usePwaInstall";
import { useActivity } from "@/lib/system/activity";
import { useFlag } from "@/lib/flags/client";
import { INSTALL_COPY, iosDismissedToast } from "./install-copy";

export { openInstallPrompt, type InstallPromptSource } from "./open-install-prompt";

const InstallPopover = dynamic(() => import("./InstallPopover").then((m) => m.InstallPopover), { ssr: false });
const InstallCard = dynamic(() => import("./InstallCard").then((m) => m.InstallCard), { ssr: false });
const IosInstallSheet = dynamic(() => import("./IosInstallSheet").then((m) => m.IosInstallSheet), { ssr: false });

type Phase = "prompt" | "installing";

export function InstallPromptRoot() {
  const pwa = usePwaInstall();
  const presentation = useOverlayPresentation("pwa_install");
  const iosDismissed = iosDismissedToast(useFlag("account-v3"));
  const request = useOverlayStore((s) => s.requests.pwa_install);
  const pathname = useOverlayStore((s) => s.context.pathname);
  const firstGameDone = useActivity((s) => s.firstGameDone);
  const [visits, setVisits] = useState<number | null>(null);
  const [phase, setPhase] = useState<Phase>("prompt");
  const shownFor = useRef<number | null>(null);
  const toastedInstall = useRef(false);

  // One visit per browser session (an (app) page opened).
  useEffect(() => {
    setVisits(countVisit(safeStorage("local"), safeStorage("session")));
  }, []);

  const source = typeof request?.payload?.source === "string" ? request.payload.source : "auto";

  // The automatic request (§8.7). Route and other prompts are the overlay store's business once requested; asking on
  // a board route is pointless, so the request waits for a page that could show it.
  useEffect(() => {
    if (request || visits === null) return;
    const e = installEligibility({
      platform: pwa.platform,
      standalone: pwa.standalone || pwa.installed,
      ua: navigator.userAgent,
      pathname,
      otherPromptOpen: false,
      now: Date.now(),
      snoozeUntil: readDismissed(safeStorage("local")).pwaInstallSnoozeUntil ?? null,
      visits,
      firstGameDone,
      explicit: false,
    });
    if (e.eligible) overlays.request("pwa_install", { source: "auto", explicit: false });
  }, [request, visits, pwa.platform, pwa.standalone, pwa.installed, pathname, firstGameDone]);

  // A request this page cannot honour (installed, standalone, an in-app or unsupported browser): drop it.
  useEffect(() => {
    if (request && !pwa.canInstall && phase !== "installing") overlays.release("pwa_install");
  }, [request, pwa.canInstall, phase]);

  // The "installed" toast, once, whichever way the app was installed while this page was open.
  useEffect(() => {
    if (!pwa.installed || toastedInstall.current) return;
    toastedInstall.current = true;
    notify.success(INSTALL_COPY.installed, { id: "pwa-install" });
  }, [pwa.installed]);

  const shown = Boolean(request) && presentation === "shown" && pwa.canInstall;

  useEffect(() => {
    if (!shown || !request || shownFor.current === request.at) return;
    shownFor.current = request.at;
    if (pwa.platform === "unsupported") return;
    track("pwa_prompt_shown", { platform: pwa.platform, trigger: triggerFor(source, visits ?? 0) });
  }, [shown, request, pwa.platform, source, visits]);

  if (!shown) return null;

  const done = () => {
    setPhase("prompt");
    overlays.release("pwa_install");
  };
  const snooze = (outcome: "dismissed" | "snoozed" | "steps_done", toast: string, iosSteps = false) => {
    snoozeInstall(safeStorage("local"), Date.now(), { iosSteps });
    track("pwa_install_result", { outcome });
    notify.info(toast, { id: "pwa-install" });
    done();
  };
  const install = async () => {
    setPhase("installing");
    const outcome = await promptInstall();
    if (outcome === "accepted") track("pwa_install_result", { outcome: "accepted" });
    if (outcome === "dismissed") snooze("dismissed", INSTALL_COPY.snoozed);
    else done();
  };
  const host = window.location.hostname;

  switch (pwa.platform) {
    case "chromium":
      return (
        <InstallPopover
          variant="chromium"
          state={phase}
          host={host}
          onInstall={() => void install()}
          onNotNow={() => snooze("snoozed", INSTALL_COPY.snoozed)}
        />
      );
    case "android":
      return (
        <InstallCard
          state={phase}
          host={host}
          onInstall={() => void install()}
          onNotNow={() => snooze("snoozed", INSTALL_COPY.snoozed)}
        />
      );
    case "ios":
      return (
        <IosInstallSheet
          onGotIt={() => snooze("steps_done", iosDismissed, true)}
          onNotNow={() => snooze("snoozed", iosDismissed, true)}
        />
      );
    case "ipad":
      return (
        <InstallPopover
          variant="ipad"
          onGotIt={() => snooze("steps_done", iosDismissed, true)}
          onNotNow={() => snooze("snoozed", iosDismissed, true)}
        />
      );
    default:
      return null;
  }
}
