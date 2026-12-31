"use client";
// The "Install app" row of Settings › Notifications (phase-10 plan §4.10; P11 cross-phase swap, interface check §3):
// rendered only while P11's `usePwaInstall().eligible` is true (this browser can install and the app is not installed);
// [Install] opens P11's platform prompt through `openInstallPrompt({ source: "settings_notifications" })`.
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { openInstallPrompt } from "@/components/pwa/open-install-prompt";
import { usePwaInstall } from "@/lib/pwa/usePwaInstall";

export function InstallAppRow({ forced }: { forced?: boolean }) {
  const { eligible } = usePwaInstall();
  if (!(forced ?? eligible)) return null;
  return (
    <div className="flex min-h-14 items-center justify-between gap-4 py-2" data-testid="install-app-row">
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-body text-cb-text">Install app</span>
        <span className="text-ui text-cb-text-soft">Get reminders on your Home Screen and open ReplayChess like an app.</span>
      </span>
      <Button
        variant="secondary"
        size="sm"
        iconStart={<Download aria-hidden="true" />}
        onClick={() => openInstallPrompt({ source: "settings_notifications" })}
        data-testid="install-app"
      >
        Install
      </Button>
    </div>
  );
}
