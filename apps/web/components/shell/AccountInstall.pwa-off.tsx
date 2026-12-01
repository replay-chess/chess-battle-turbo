"use client";

// The account menu's install entry, NEXT_PUBLIC_PWA_V3 OFF (the default; interface check R0.1): today's behaviour
// exactly. The "Install App" item comes from useAccountActions (legacy usePWAInstall) and opens today's IOSInstallModal
// on iOS. Variant point (config/build/p11.mjs, tag `pwa`): a build with the switch on compiles
// ./AccountInstall.pwa-on.tsx instead, so the legacy modal never reaches a v3 build.
import { IOSInstallModal } from "@/app/components/IOSInstallModal";
import type { AccountItem } from "./useAccountActions";

export function useAccountInstall(
  items: AccountItem[],
  iosInstall: { open: boolean; onClose: () => void },
  demo: boolean,
): { items: AccountItem[]; dialog: React.ReactNode } {
  void demo;
  return { items, dialog: <IOSInstallModal isOpen={iosInstall.open} onClose={iosInstall.onClose} /> };
}
