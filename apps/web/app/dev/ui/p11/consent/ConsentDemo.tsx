"use client";

// The consent design states on the real components (phase-11 plan §4 S21; boards V3CookieConsent, V3iPhoneCookie,
// V3iPadPCookie). Demo only: the buttons move between states and record nothing (no cookie, no PUT, no event).
import { useState } from "react";
import { ConsentBar } from "@/components/consent/ConsentBar";
import { ConsentPreferences } from "@/components/consent/ConsentPreferences";
import { ConsentSavedToast, SAVED_MESSAGES } from "@/components/consent/ConsentRoot";
import { NO_CONSENT } from "@/lib/consent/cookie";
import type { ConsentDemoState } from "./demo-states";


export function ConsentDemo({ state: initial }: { state: ConsentDemoState }) {
  const [state, setState] = useState<ConsentDemoState>(initial);
  const [saved, setSaved] = useState<string>(SAVED_MESSAGES.reject);
  const done = (text: string) => {
    setSaved(text);
    setState("saved");
  };
  return (
    <div data-testid="consent-demo" data-demo={`V3CookieConsent.${state}`}>
      {state === "bar" || state === "preferences" ? (
        <ConsentBar
          onAccept={() => done(SAVED_MESSAGES.accept_all)}
          onReject={() => done(SAVED_MESSAGES.reject)}
          onPreferences={() => setState("preferences")}
        />
      ) : null}
      {state === "preferences" ? (
        <ConsentPreferences
          open
          initial={NO_CONSENT}
          onClose={() => setState("bar")}
          onReject={() => done(SAVED_MESSAGES.reject)}
          onAccept={() => done(SAVED_MESSAGES.accept_all)}
          onSave={() => done(SAVED_MESSAGES.save)}
        />
      ) : null}
      {state === "saved" ? <ConsentSavedToast text={saved} /> : null}
      {state === "gone" ? (
        <p className="m-0 px-6 py-4 text-sm text-cb-text-soft">
          No consent UI.{" "}
          <button
            type="button"
            onClick={() => setState("bar")}
            className="inline-flex min-h-11 cursor-pointer items-center bg-transparent p-0 text-sm text-cb-text underline decoration-current/25 underline-offset-3"
          >
            Cookie settings
          </button>{" "}
          reopens the bar.
        </p>
      ) : null}
    </div>
  );
}
