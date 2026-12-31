"use client";

// The app shell's two consent islands, fed by the (app) layout's server seed (lib/consent/seed.server.ts; phase-11
// plan §5.2 S21 "no CLS"; verify-2 UI M3 / plan m1). Both render only on NEXT_PUBLIC_CONSENT_BAR builds.
//
// - ConsentSeed: a new device of a member who has a stored choice. The choice becomes this device's cookie before
//   ConsentRoot boots (its effect runs after the page's, ConsentMount sits after the page in the root layout), so the
//   bar never mounts and GET /api/consent is never sent.
// - ConsentSlotReserve: a member with no choice anywhere. The bar's own box, invisible and inert, rendered on the
//   server at the end of the stage (ViewportStage `consentReserve`), so the page is laid out with the bar's room from
//   the first paint; the live bar portals into [data-rc-consent-slot] and the reserve gives way to it in the same
//   frame (components/consent/consent.css), or goes once a choice exists or the bar is deferred (a board route on a
//   phone: the compact box is never rendered there).
import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { adoptStoredCookie } from "@/lib/consent/adopt";
import type { StoredConsent } from "@/lib/consent/client";
import { choiceOf } from "@/lib/consent/cookie";
import { getConsent, subscribeConsent } from "@/lib/consent/store";
import { isImmersivePath, useOverlayPresentation } from "@/lib/overlays/store";
import { ConsentBarView } from "./ConsentBarView";

export function ConsentSeed({ stored }: { stored: StoredConsent }) {
  useEffect(() => {
    if (getConsent()) return;
    const cookie = adoptStoredCookie(stored);
    void import("@/lib/consent/apply").then((m) => m.bootConsent(choiceOf(cookie)));
  }, [stored]);
  return null;
}

const hasChoice = () => getConsent() !== null;
const subscribe = (onChange: () => void) => subscribeConsent(() => onChange());

export function ConsentSlotReserve() {
  const pathname = usePathname() ?? "/";
  const presentation = useOverlayPresentation("cookie_consent");
  const chosen = useSyncExternalStore(subscribe, hasChoice, () => false);
  if (chosen || presentation === "deferred") return null;
  return (
    <div aria-hidden="true" inert className="pointer-events-none invisible" data-consent-reserve="">
      <div className="rc-consent-reserve-wide">
        <ConsentBarView placement="slot" compact={false} reserve />
      </div>
      {isImmersivePath(pathname) ? null : (
        <div className="rc-consent-reserve-compact">
          <ConsentBarView placement="slot" compact reserve />
        </div>
      )}
    </div>
  );
}
