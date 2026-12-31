"use client";

// ConsentPreferences (phase-11 plan §4 S21 state `preferences`; boards V3CookieConsent, V3iPhoneCookie,
// V3iPadPCookie; owner WP-G). A lazy chunk. The UI kit's Dialog (520 px) on desktop, iPad landscape and iPad portrait
// (as drawn), a bottom Sheet on phones; Radix gives the focus trap, Esc and focus return to the trigger.
//
// Switch rows (role="switch"): Essential (on, disabled), Analytics, Error replay, Marketing. Nothing is on unless the
// visitor's stored choice says so; with Global Privacy Control everything starts off. Three equal secondary buttons:
// "Reject non-essential", "Save choices", "Accept all"; then the "Cookie policy" link.
import { useState } from "react";
import Link from "next/link";
import { Dialog, DialogBody, DialogContent } from "@/components/ui/dialog";
import { SheetContent } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { SwitchRow } from "@/components/ui/switch";
import { useMediaQuery } from "@/components/ui/use-media-query";
import type { ConsentChoice } from "@/lib/consent/cookie";

export const PREFERENCES_INTRO =
  "Everything except essential is off until you switch it on. You can change this any time from Cookie settings in the footer.";

export const CATEGORY_COPY = {
  essential: { label: "Essential", description: "Sign-in, your board settings, keeping games in sync. Always on." },
  analytics: { label: "Analytics", description: "PostHog: which pages are used, so we fix the right things." },
  replay: { label: "Error replay", description: "A recording of the page when something breaks, without what you type." },
  marketing: { label: "Marketing", description: "Measures which ads brought you here. We run none today." },
} as const;

/** Phones use the bottom sheet (the iPhone board); iPad portrait keeps the centred dialog (the iPad board). */
const PHONE_MQ = "(max-width: 600px)";

export type ConsentPreferencesProps = {
  open: boolean;
  /** The switches' starting values (the stored choice, or all off; all off with GPC). */
  initial: ConsentChoice;
  onClose: () => void;
  onReject: () => void;
  onAccept: () => void;
  onSave: (choice: ConsentChoice) => void;
  /** Where focus goes back when the dialog closes (the "Preferences" or "Cookie settings" button that opened it). */
  returnFocus?: () => HTMLElement | null;
};

export function ConsentPreferences({ open, initial, onClose, onReject, onAccept, onSave, returnFocus }: ConsentPreferencesProps) {
  const phone = useMediaQuery(PHONE_MQ);
  const [choice, setChoice] = useState<ConsentChoice>(initial);
  const set = (key: keyof ConsentChoice) => (value: boolean) => setChoice((c) => ({ ...c, [key]: value }));
  // Radix returns focus to a DialogTrigger; this dialog has none (it opens from the bar or from openCookieSettings()).
  const onCloseAutoFocus = (event: Event) => {
    const el = returnFocus?.();
    if (el && el.isConnected) {
      event.preventDefault();
      el.focus();
    }
  };

  const body = (
    <div className="flex flex-col gap-3" data-testid="consent-preferences">
      <p className="m-0 text-sm text-cb-text-soft">{PREFERENCES_INTRO}</p>
      <div className="flex flex-col divide-y divide-cb-border">
        <SwitchRow
          label={CATEGORY_COPY.essential.label}
          description={CATEGORY_COPY.essential.description}
          checked
          disabled
          onCheckedChange={() => undefined}
          data-testid="consent-switch-essential"
        />
        <SwitchRow
          label={CATEGORY_COPY.analytics.label}
          description={CATEGORY_COPY.analytics.description}
          checked={choice.analytics}
          onCheckedChange={set("analytics")}
          data-testid="consent-switch-analytics"
        />
        <SwitchRow
          label={CATEGORY_COPY.replay.label}
          description={CATEGORY_COPY.replay.description}
          checked={choice.replay}
          onCheckedChange={set("replay")}
          data-testid="consent-switch-replay"
        />
        <SwitchRow
          label={CATEGORY_COPY.marketing.label}
          description={CATEGORY_COPY.marketing.description}
          checked={choice.marketing}
          onCheckedChange={set("marketing")}
          data-testid="consent-switch-marketing"
        />
      </div>
      <div className="grid grid-cols-3 gap-2 max-[420px]:grid-cols-1">
        <Button type="button" variant="secondary" onClick={onReject} data-testid="consent-prefs-reject" className="min-w-0 whitespace-normal px-2">
          Reject non-essential
        </Button>
        <Button type="button" variant="secondary" onClick={() => onSave(choice)} data-testid="consent-prefs-save" className="min-w-0 whitespace-normal px-2">
          Save choices
        </Button>
        <Button type="button" variant="secondary" onClick={onAccept} data-testid="consent-prefs-accept" className="min-w-0 whitespace-normal px-2">
          Accept all
        </Button>
      </div>
      <Link
        href="/cookies"
        className="inline-flex min-h-11 items-center self-start px-1 text-sm text-cb-text underline decoration-current/25 underline-offset-3 hover:decoration-current"
      >
        Cookie policy
      </Link>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      {phone ? (
        <SheetContent
          title="Cookie Preferences"
          data-testid="consent-preferences-surface"
          data-surface="sheet"
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {body}
        </SheetContent>
      ) : (
        <DialogContent
          title="Cookie Preferences"
          size="md"
          className="w-[min(520px,calc(100vw-32px))]"
          data-testid="consent-preferences-surface"
          data-surface="dialog"
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <DialogBody className="pt-3">{body}</DialogBody>
        </DialogContent>
      )}
    </Dialog>
  );
}
