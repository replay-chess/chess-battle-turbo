"use client";

// ConsentRoot (phase-11 plan §4 S21, §5.2 S21, §5.3 "Consent", §8.5, D6, D7; owner WP-G): the cookie consent bar,
// preferences dialog and "saved" toast, mounted once in the root layout when NEXT_PUBLIC_CONSENT_BAR is on (through
// ./ConsentMount.consent-on.tsx, a variant point: builds with the switch off never compile this file). No Clerk, no
// TanStack Query (D2): the cookie and the plain-fetch client (lib/consent/client.ts) are all it needs. The bar and the
// dialog are lazy chunks, loaded only when shown.
//
// States (boards V3CookieConsent, V3iPhoneCookie, V3iPadPCookie): `bar` (no valid rc_consent cookie) → `preferences`
// (the bar's "Preferences", or `openCookieSettings()` from the footer, Settings or the account menu) → `saved` (a 4 s
// toast) → `gone`. A signed-in visitor without the cookie (a new device) first gets the stored choice from
// GET /api/consent (≤ 1.5 s): when there is one it is written to the cookie and applied, and the bar never shows.
// The overlay store (lib/overlays/store.ts, kind `cookie_consent`) decides where it may show: never over a board on
// phones and iPad portrait (deferred to the next non-board route); it blocks the install and update prompts.
//
// Final exports: `ConsentRoot` (no props) and `openCookieSettings()` (re-exported from ./open-cookie-settings.ts, the
// light module callers import).
import "./consent.css";
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { changeConsent, bootConsent, gpcEnabled, type ConsentMethod, type ConsentSource } from "@/lib/consent/apply";
import { adoptStoredCookie, writeConsentCookie } from "@/lib/consent/adopt";
import { fetchStoredConsent, flushPendingConsent, putConsent, type StoredConsent } from "@/lib/consent/client";
import {
  ACCEPT_ALL,
  NO_CONSENT,
  choiceOf,
  consentCookieOf,
  type ConsentChoice,
  type ConsentCookie,
} from "@/lib/consent/cookie";
import { getConsent, refreshConsentFromCookie, setConsent } from "@/lib/consent/store";
import { authHintFromCookies } from "@/lib/auth/auth-hint";
import { markAnonChoice } from "@/lib/consent/sync-pending";
import { CONSENT_EST_ATTR } from "@/lib/consent/hint";
import { overlays, useOverlayPresentation, useOverlayStore } from "@/lib/overlays/store";

export { openCookieSettings } from "./open-cookie-settings";

const ConsentBar = dynamic(() => import("./ConsentBar").then((m) => m.ConsentBar), { ssr: false });
const ConsentPreferences = dynamic(() => import("./ConsentPreferences").then((m) => m.ConsentPreferences), {
  ssr: false,
});

/** The same class as OverlayHost's (phones and iPad portrait < 1100 px), for pages without the app's host. */
const COMPACT_QUERY = "(max-width: 1099.98px)";
export const SAVED_TOAST_MS = 4_000;
const DEMO_PATH = "/dev/ui/p11/consent";

export const SAVED_MESSAGES: Record<ConsentMethod, string> = {
  accept_all: "All cookies allowed",
  reject: "Only essential cookies",
  save: "Your choices are saved",
};

type SettingsFrom = "footer" | "settings" | "menu";

function isSettingsFrom(v: unknown): v is SettingsFrom {
  return v === "footer" || v === "settings" || v === "menu";
}

const writeCookie = writeConsentCookie;

/** A new device: adopt the stored choice (cookie, store, the categories it allows), with no event and no PUT. */
function adoptStored(stored: StoredConsent): void {
  bootConsent(choiceOf(adoptStoredCookie(stored)));
}

/** Another tab chose: start what became allowed, stop what was withdrawn, track nothing (that tab did). */
function followOtherTab(next: ConsentCookie | null, prev: ConsentCookie | null): void {
  const n = choiceOf(next);
  const p = choiceOf(prev);
  const turnedOn = { analytics: n.analytics && !p.analytics, replay: n.replay && !p.replay, marketing: false };
  if (turnedOn.analytics || turnedOn.replay) bootConsent(turnedOn);
  // With `was` on wherever `next` is on, changeConsent only withdraws (and never tracks).
  const was = { analytics: p.analytics || n.analytics, replay: p.replay || n.replay, marketing: p.marketing };
  const target = next ?? consentCookieOf(NO_CONSENT, { nowMs: Date.now() });
  changeConsent(target, was, { method: "save", source: "settings" });
}

export function ConsentRoot() {
  const pathname = usePathname() ?? "/";
  const presentation = useOverlayPresentation("cookie_consent");
  const request = useOverlayStore((s) => s.requests.cookie_consent ?? null);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [prefsSource, setPrefsSource] = useState<ConsentSource>("banner");
  const [initial, setInitial] = useState<ConsentChoice>(NO_CONSENT);
  const [toast, setToast] = useState<{ text: string; key: number } | null>(null);
  const [hasChoice, setHasChoice] = useState(() => getConsent() !== null);
  // GET /api/consent runs at most once per tab for a signed-in visitor (the boot, or after a sign-in on this tab).
  const askedSignedIn = useRef(false);
  // The button that opened the preferences, for focus return.
  const opener = useRef<HTMLElement | null>(null);

  // The overlay context on pages without the app's OverlayHost (marketing, auth, system): the route and the class.
  useEffect(() => {
    const mq = window.matchMedia(COMPACT_QUERY);
    const sync = () => useOverlayStore.getState().setContext({ pathname, compact: mq.matches });
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [pathname]);

  // Once per tab: re-send a choice made offline; then the stored choice (signed in, new device) or the bar.
  useEffect(() => {
    void flushPendingConsent();
    if (getConsent()) return;
    let cancelled = false;
    void (async () => {
      if (authHintFromCookies(document.cookie).signedIn) {
        askedSignedIn.current = true;
        const stored = await fetchStoredConsent();
        if (cancelled) return;
        if (stored && !getConsent()) {
          adoptStored(stored);
          setHasChoice(true);
          return;
        }
      }
      if (!cancelled && !getConsent()) overlays.request("cookie_consent", { view: "bar" });
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Signed in on this tab (the bar showed on the sign-in page): a stored choice from another device replaces the bar.
  useEffect(() => {
    if (askedSignedIn.current || getConsent()) return;
    if (!useOverlayStore.getState().requests.cookie_consent) return;
    if (!authHintFromCookies(document.cookie).signedIn) return;
    askedSignedIn.current = true;
    void fetchStoredConsent().then((stored) => {
      if (!stored || getConsent()) return;
      adoptStored(stored);
      setHasChoice(true);
      overlays.release("cookie_consent");
    });
  }, [pathname]);

  // A choice made in another tab (read when this tab regains focus).
  useEffect(() => {
    const onFocus = () => {
      const prev = getConsent();
      const next = refreshConsentFromCookie();
      if (next === prev) return;
      followOtherTab(next, prev);
      setHasChoice(next !== null);
      if (next && !prefsOpen) overlays.release("cookie_consent");
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [prefsOpen]);

  // `openCookieSettings(from)`: the preferences open on the visitor's current choice (all off with GPC).
  const settingsRequestAt = request?.payload?.view === "preferences" ? request.at : null;
  const settingsFrom = request?.payload?.from;
  useEffect(() => {
    if (settingsRequestAt === null) return;
    const current = getConsent();
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setInitial(gpcEnabled() ? NO_CONSENT : choiceOf(current));
    setPrefsSource("settings");
    setPrefsOpen(true);
    if (isSettingsFrom(settingsFrom)) {
      const from = settingsFrom;
      void import("@/lib/analytics/track").then(({ track }) => track("consent_settings_opened", { from }));
    }
  }, [settingsRequestAt, settingsFrom]);

  // The pre-paint room for the bar (lib/consent/hint.ts): the live bar takes it over; when it is clear that no bar shows
  // here (a choice exists, or the bar is deferred on this route), the room goes back to the page.
  useEffect(() => {
    const root = document.documentElement;
    if (!root.hasAttribute(CONSENT_EST_ATTR)) return;
    const decided = hasChoice || getConsent() !== null || presentation === "deferred";
    if (!decided) return;
    root.removeAttribute(CONSENT_EST_ATTR);
    if (!document.querySelector('[data-testid="consent-bar"]')) root.removeAttribute("data-rc-consent");
  }, [hasChoice, presentation]);

  // The saved toast lasts 4 s.
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), SAVED_TOAST_MS);
    return () => clearTimeout(t);
  }, [toast]);

  // Deferred (a board route on a phone): close the dialog; the request stays and shows on the next page.
  useEffect(() => {
    if (presentation === "deferred") setPrefsOpen(false);
  }, [presentation]);

  const choose = (choice: ConsentChoice, method: ConsentMethod) => {
    const prev = getConsent();
    const next = consentCookieOf(choice, { nowMs: Date.now(), anonId: prev?.anonId ?? null });
    writeCookie(next);
    setConsent(next);
    // Answered signed out on this tab: the one choice a sign-in on this tab may copy to the account (security N1).
    if (!authHintFromCookies(document.cookie).signedIn) markAnonChoice(next);
    changeConsent(next, prev ? choiceOf(prev) : null, { method, source: prefsSource });
    void putConsent({ v: 1, ...choiceOf(next), method, source: prefsSource, anonId: next.anonId });
    setHasChoice(true);
    setPrefsOpen(false);
    setPrefsSource("banner");
    overlays.release("cookie_consent");
    setToast({ text: SAVED_MESSAGES[method], key: Date.now() });
  };

  const openPreferencesFromBar = () => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setInitial(gpcEnabled() ? NO_CONSENT : choiceOf(getConsent()));
    setPrefsSource("banner");
    setPrefsOpen(true);
  };

  const closePreferences = () => {
    setPrefsOpen(false);
    setPrefsSource("banner");
    // Before any choice the bar comes back; after one, Cookie settings was only a look.
    if (getConsent()) overlays.release("cookie_consent");
    else overlays.request("cookie_consent", { view: "bar" });
  };

  // The design-state route draws its own bar and dialog (app/dev/ui/p11/consent): the live one steps aside there.
  const shown = presentation === "shown" && !pathname.startsWith(DEMO_PATH);
  return (
    <>
      {shown && !hasChoice ? (
        <ConsentBar
          onAccept={() => choose(ACCEPT_ALL, "accept_all")}
          onReject={() => choose(NO_CONSENT, "reject")}
          onPreferences={openPreferencesFromBar}
        />
      ) : null}
      {shown && prefsOpen ? (
        <ConsentPreferences
          key={settingsRequestAt ?? "bar"}
          open
          initial={initial}
          onClose={closePreferences}
          onReject={() => choose(NO_CONSENT, "reject")}
          onAccept={() => choose(ACCEPT_ALL, "accept_all")}
          onSave={(c) => choose(c, "save")}
          returnFocus={() => opener.current}
        />
      ) : null}
      {toast ? <ConsentSavedToast key={toast.key} text={toast.text} /> : null}
    </>
  );
}

/** The `saved` state: "<what was saved> · change it in Cookie settings" (role="status", 4 s). */
export function ConsentSavedToast({ text }: { text: string }) {
  return (
    <div
      role="status"
      data-testid="consent-saved"
      className="rc-consent-toast rc-consent-enter flex min-h-12 items-center gap-2.5 border border-cb-border-strong bg-cb-surface px-3.5 py-1.5 text-sm text-cb-text shadow-[0_4px_14px_rgba(0,0,0,0.08)]"
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" className="size-[18px] shrink-0 text-cb-good" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M20 6 9 17l-5-5" />
      </svg>
      <span className="min-w-0 flex-1">{text} · change it in Cookie settings</span>
    </div>
  );
}
