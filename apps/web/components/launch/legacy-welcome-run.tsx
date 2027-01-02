"use client";

// The page side of the cut-over for a returning browser of the pre-launch site (phase-13 plan §4 S5, §5.2, D13; owner
// P13-G). Loaded on demand by ./LegacyWelcome.tsx on NEXT_PUBLIC_LAUNCH_EDGE builds only.
//
// 1. lib/storage/migrate.ts removes the legacy keys nothing reads any more (once per device).
// 2. The new service worker's legacy eviction (worker/legacy-evict.ts) leaves a note in Cache Storage and posts
//    LEGACY_EVICTED. The page takes the note (once), and reloads once unless it is a board page, so the tab runs on fresh
//    HTML and chunks with no legacy worker behind it.
// 3. Then, once per device and never on a board page, the info toast "ReplayChess has a new look…" (6 s), and once
//    analytics consent allows it, `system_legacy_migrated`. Only when something was actually removed, and not while the
//    legacy worker's caches are still there (its eviction is on the way: the toast and the event wait for its count).
//    Not while the consent bar asks for a choice either: the old site never set `rc_consent`, so every returning
//    browser meets the bar on this very load, and on phones the toast would cover its buttons (verify-1 UI F1). A
//    consent choice runs this again: the toast shows then, and the event goes as soon as the choice allows it.
//    "Asks" means the bar is up or about to be (its overlay request is `shown`, or not made yet): where the overlay
//    store defers the bar to the next page (a short compact screen on Home or the Train hub), the toast does not wait
//    for a bar that is not there (verify-1 re-run UI U2), and a change of that presentation runs this again.
//    After a choice the consent bar shows its own "saved" confirmation for 4 s, from its own corner: the welcome waits
//    until that confirmation has gone, so the two never stack in two placements at once (verify-1 re-run UI U1).
import { Info } from "lucide-react";
import { toast } from "sonner";
import { ToastBody } from "@/components/ui/toast";
import { consentGateOn, getConsent, subscribeConsent } from "@/lib/consent/store";
import { overlays, resolvePresentations, useOverlayStore } from "@/lib/overlays/store";
import { LEGACY_MARKER_NAMES, LEGACY_NOTE_CACHE, LEGACY_NOTE_URL, isLegacyEvictedNote, requestNewWorker, type LegacyEvictedNote } from "@/lib/launch/legacy-sw";
import {
  localStore,
  markWelcomeShown,
  migrateLegacyStorage,
  recordLegacyResult,
  sendLegacyMigrated,
  sessionStore,
  takeLegacyReload,
  welcomeToShow,
} from "@/lib/storage/migrate";

export const WELCOME_TEXT = "ReplayChess has a new look. Your account and games came with you.";
/** Plan §4 S5: 6 s (the kit's plain info toast is 3 s). */
export const WELCOME_MS = 6000;
export const WELCOME_TOAST_ID = "legacy-welcome";

/** The eviction note the worker left, taken once (the cache is deleted), or null. */
async function takeNote(): Promise<LegacyEvictedNote | null> {
  if (typeof caches === "undefined") return null;
  try {
    if (!(await caches.has(LEGACY_NOTE_CACHE))) return null;
    const res = await (await caches.open(LEGACY_NOTE_CACHE)).match(LEGACY_NOTE_URL);
    await caches.delete(LEGACY_NOTE_CACHE);
    const data: unknown = res ? await res.json() : null;
    return isLegacyEvictedNote(data) ? data : null;
  } catch {
    return null;
  }
}

/** The legacy worker's caches are still here: its eviction (and the note with its count) is still to come. */
async function evictionPending(): Promise<boolean> {
  if (typeof caches === "undefined") return false;
  try {
    return (await caches.keys()).some((n) => LEGACY_MARKER_NAMES.includes(n));
  } catch {
    return false;
  }
}

function showWelcome(): void {
  // The kit's info toast (components/ui/toast.tsx `notify.info`), with the 6 s this message needs.
  toast.info(<ToastBody text={WELCOME_TEXT} duration={WELCOME_MS} />, {
    icon: <Info aria-hidden="true" className="size-4 text-cb-text" />,
    duration: WELCOME_MS,
    id: WELCOME_TOAST_ID,
    testId: "toast-info",
  });
}

/** The consent bar's own "saved" confirmation (components/consent/ConsentRoot.tsx ConsentSavedToast). */
export const CONSENT_SAVED_SELECTOR = '[data-testid="consent-saved"]';
/** The saved confirmation mounts on the render after the choice: how long to look for it before going on without it. */
const SAVED_APPEAR_MS = 600;
/** Never wait longer than this for it to leave (it lasts 4 s). */
const SAVED_MAX_WAIT_MS = 8000;

/** Whether the consent bar asks on this page now (or is about to): no choice yet and its overlay is not deferred. */
export function consentAsking(): boolean {
  if (!consentGateOn() || getConsent() !== null) return false;
  return overlays.presentationOf("cookie_consent") !== "deferred";
}

/** Resolves once the consent "saved" confirmation is gone (or never showed). */
async function consentToastGone(): Promise<void> {
  if (typeof document === "undefined") return;
  const start = Date.now();
  let seen = false;
  while (Date.now() - start < SAVED_MAX_WAIT_MS) {
    const present = document.querySelector(CONSENT_SAVED_SELECTOR) !== null;
    if (present) seen = true;
    else if (seen || Date.now() - start >= SAVED_APPEAR_MS) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

let chain: Promise<void> = Promise.resolve();
/**
 * When the viewer last made a consent choice on this page (0: never). Set synchronously by the consent listener, so a
 * run started by the overlay change that the same choice causes (ConsentRoot releases the bar inside its own listener,
 * which may run first) still waits for the bar's confirmation.
 */
let choiceAt = 0;
/** A note (or message) was already counted on this page: a later message is the same eviction. */
let counted = false;
/** The new worker was asked for on this page. */
let asked = false;

async function run(message: LegacyEvictedNote | null): Promise<void> {
  const local = localStore();
  const keys = migrateLegacyStorage(local);
  let note = await takeNote();
  if (!note && message && !counted) note = message;
  if (note) counted = true;
  if (keys > 0 || note) recordLegacyResult(local, { sw: Boolean(note), caches: note?.deleted ?? 0, keys });
  if (note && takeLegacyReload(sessionStore(), window.location.pathname)) {
    window.location.reload();
    return;
  }
  // Wait for the worker's eviction before the toast and the event, so they carry its count (its message runs this again).
  // The new worker is asked for once: the browser's own check may never come on this page (lib/launch/legacy-sw.ts).
  if (await evictionPending()) {
    if (!asked && typeof navigator !== "undefined") {
      asked = true;
      void requestNewWorker(navigator.serviceWorker);
    }
    return;
  }
  sendLegacyMigrated(local);
  if (welcomeToShow(local, window.location.pathname)) {
    if (consentAsking()) return; // the bar asks: a consent choice (or its deferral) runs this again
    if (choiceAt > 0 && Date.now() - choiceAt < SAVED_MAX_WAIT_MS) await consentToastGone();
    if (!welcomeToShow(local, window.location.pathname)) return;
    markWelcomeShown(local);
    showWelcome();
  }
}

/** One pass of the clean-up (runs are queued, so a message during a run waits for it). Never throws. */
export function runLegacyWelcome(message: LegacyEvictedNote | null = null): Promise<void> {
  chain = chain.then(() => run(message)).catch(() => undefined);
  return chain;
}

/**
 * Runs once now, again when the worker reports an eviction, on a consent choice, and when the consent bar's
 * presentation changes (shown → deferred on a short screen, or back). Returns the unsubscribe.
 */
export function startLegacyWelcome(): () => void {
  void runLegacyWelcome();
  const consentOf = (s: ReturnType<typeof useOverlayStore.getState>) => resolvePresentations(s.requests, s.context).cookie_consent;
  const stopOverlay = useOverlayStore.subscribe((s, prev) => {
    if (consentOf(s) !== consentOf(prev)) void runLegacyWelcome();
  });
  const stopChoice = subscribeConsent((next) => {
    if (next !== null) choiceAt = Date.now();
    void runLegacyWelcome();
  });
  const stopConsent = () => {
    stopChoice();
    stopOverlay();
  };
  const sw = typeof navigator !== "undefined" && "serviceWorker" in navigator ? navigator.serviceWorker : null;
  if (!sw) return stopConsent;
  const onMessage = (e: MessageEvent) => {
    if (isLegacyEvictedNote(e.data)) void runLegacyWelcome(e.data);
  };
  sw.addEventListener("message", onMessage);
  return () => {
    stopConsent();
    sw.removeEventListener("message", onMessage);
  };
}
