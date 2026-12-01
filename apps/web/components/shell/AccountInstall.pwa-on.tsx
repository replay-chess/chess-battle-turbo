"use client";

// The account menu's install entry, NEXT_PUBLIC_PWA_V3 ON (phase-11 plan §4 S22, D14, §2.4; owner WP-H): "Install App"
// shows while this browser can install the app (lib/pwa/usePwaInstall `canInstall`: Chromium holding its install event,
// or iOS/iPadOS Safari, and not installed) and opens the platform's prompt through `openInstallPrompt({ source:
// "account_menu" })` (an explicit open: no visit or snooze rule). The legacy item from useAccountActions (old hook,
// IOSInstallModal) is replaced. Variant point: compiled in place of ./AccountInstall.pwa-off.tsx.
import { Download } from "lucide-react";
import { openInstallPrompt } from "@/components/pwa/open-install-prompt";
import { trackShell } from "@/lib/analytics/shell-events";
import { usePwaInstall } from "@/lib/pwa/usePwaInstall";
import type { AccountItem } from "./useAccountActions";

export function useAccountInstall(
  items: AccountItem[],
  iosInstall: { open: boolean; onClose: () => void },
  demo: boolean,
): { items: AccountItem[]; dialog: React.ReactNode } {
  void iosInstall;
  const { canInstall } = usePwaInstall();
  const rest = items.filter((i) => i.id !== "install");
  if (!canInstall) return { items: rest, dialog: null };
  const item: AccountItem = {
    id: "install",
    label: "Install App",
    icon: Download,
    // The prompt is a dialog: open it once the menu (and its focus return) is done.
    deferred: true,
    run: () => {
      trackShell({ name: "shell_account_action", action: "install" }, { demo });
      if (!demo) openInstallPrompt({ source: "account_menu" });
    },
  };
  // Where today's item sits: after the theme switch.
  const at = rest.findIndex((i) => i.id === "theme");
  const out = [...rest];
  out.splice(at >= 0 ? at + 1 : out.length, 0, item);
  return { items: out, dialog: null };
}
