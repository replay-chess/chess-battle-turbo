"use client";

// The install capability of this page (phase-11 plan §4 S22, §8.7, D14; owner WP-H). Replaces lib/hooks/usePWAInstall.ts
// on NEXT_PUBLIC_PWA_V3 builds (the old hook stays for the off branch until the post-flip cleanup, interface check R0.2).
//
// One module-level store per tab: the `beforeinstallprompt` event is captured as soon as this module loads (it can fire
// before React hydrates) and kept until it is used; `appinstalled` marks the app installed and records `pwa_installed`.
// Readers: InstallPromptRoot (the prompts), the account menu's "Install App" item (`canInstall`), and P10's Settings ›
// Notifications "Install app" row (`canInstall`, also exposed as `eligible`, the name P10's plan uses).
import { useSyncExternalStore } from "react";
import { track } from "@/lib/analytics/track";
import { isStandalone, readPlatformInput, resolvePlatform, type InstallPlatform } from "./install-eligibility";

/** The non-standard Chromium event (not in lib.dom). */
type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform?: string }>;
};

export type InstallOutcome = "accepted" | "dismissed" | "unavailable";

export type PwaInstallSnapshot = {
  platform: InstallPlatform;
  /** Running as the installed app. */
  standalone: boolean;
  /** `appinstalled` fired on this page. */
  installed: boolean;
  /** A `beforeinstallprompt` event is held (Chromium can show its install dialog). */
  promptCaptured: boolean;
  /** The platform can install and the app is not installed: the explicit entry points (menu, Settings) show. */
  canInstall: boolean;
  /** Same as `canInstall` (P10's Settings row reads `usePwaInstall().eligible`). */
  eligible: boolean;
};

const SERVER: PwaInstallSnapshot = {
  platform: "unsupported",
  standalone: false,
  installed: false,
  promptCaptured: false,
  canInstall: false,
  eligible: false,
};

let deferred: BeforeInstallPromptEvent | null = null;
let installed = false;
let cached: PwaInstallSnapshot | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  cached = null;
  for (const l of listeners) l();
}

function onBeforeInstallPrompt(e: Event): void {
  // Keep Chromium's own mini-infobar away: the app asks at the right moment (§8.7).
  e.preventDefault();
  deferred = e as BeforeInstallPromptEvent;
  emit();
}

function onAppInstalled(): void {
  deferred = null;
  installed = true;
  track("pwa_installed", {});
  emit();
}

let capturing = false;
/** Starts listening for the install events (idempotent; runs when the module loads in a browser). */
export function startInstallCapture(): void {
  if (capturing || typeof window === "undefined") return;
  capturing = true;
  window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
  window.addEventListener("appinstalled", onAppInstalled);
}
startInstallCapture();

export function installSnapshot(): PwaInstallSnapshot {
  if (typeof window === "undefined") return SERVER;
  if (cached) return cached;
  const standalone = isStandalone();
  const platform = resolvePlatform(readPlatformInput(deferred !== null));
  const canInstall = !standalone && !installed && platform !== "unsupported";
  cached = { platform, standalone, installed, promptCaptured: deferred !== null, canInstall, eligible: canInstall };
  return cached;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Opens Chromium's install dialog with the captured event and resolves with the member's choice. The event can be
 * used once: it is dropped afterwards (Chromium fires a new one later if the app is still installable).
 */
export async function promptInstall(): Promise<InstallOutcome> {
  const e = deferred;
  if (!e) return "unavailable";
  try {
    await e.prompt();
    const choice = await e.userChoice;
    return choice.outcome === "accepted" ? "accepted" : "dismissed";
  } catch {
    return "unavailable";
  } finally {
    if (deferred === e) deferred = null;
    emit();
  }
}

export function usePwaInstall(): PwaInstallSnapshot & { install: () => Promise<InstallOutcome> } {
  const snap = useSyncExternalStore(subscribe, installSnapshot, () => SERVER);
  return { ...snap, install: promptInstall };
}
