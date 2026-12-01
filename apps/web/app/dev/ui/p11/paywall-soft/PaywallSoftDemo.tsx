"use client";

// The V3PaywallSoft demo (phase-11 plan S4): the game-setup panel's membership card in its two states and the renew
// sheet (a centred dialog on desktop and iPad landscape, a bottom sheet on phones and iPad portrait: the kit's
// ResponsiveDialog; Esc, the scrim, the close button and "Not now" close it and return focus to the trigger). Copy from
// the board, prices from the billing catalog; the three usage pips are dropped (Phase 0 deleted the daily meter); the
// "Look back at past reviews" row is not drawn because B26 read-only access is not approved (Q14 default). A legacy $8
// member is never offered $8 again: the renew price is the current monthly one.
import Link from "next/link";
import { useState } from "react";
import { StaticBoard } from "@/components/board/StaticBoard";
import { PlanCta } from "@/components/billing/PlanCta";
import { Button } from "@/components/ui/button";
import { ResponsiveDialog } from "@/components/ui/responsive-dialog";
import { Segmented } from "@/components/ui/segmented";
import { BILLING_PLANS, formatPrice } from "@/lib/billing/plans";
import type { PaywallSoftState } from "./states";


const FEN = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24";
const MONTHLY = formatPrice(BILLING_PLANS.monthly.priceCents);
const YEARLY = formatPrice(BILLING_PLANS.yearly.priceCents);
const ENDED_ON = "12 Nov";
const FEATURES = [
  "Analysis of every Chess.com game you play",
  "Your recurring mistakes, found and ranked",
  "Daily puzzles built from your own mistakes",
  "Ask the coach about any move, fair use applies",
];
/** D18 without Phase 7's RenewSheet: where every renew path leads. */
const RENEW_HREF = "/pricing?reason=ended";

function Check() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 flex-none">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

export function PaywallSoftDemo({ state }: { state: PaywallSoftState }) {
  const [open, setOpen] = useState(state === "sheet_open");
  const ended = state !== "under_limit";
  return (
    <div className="flex min-h-dvh items-center justify-center gap-5 bg-cb-bg p-4 font-sans text-cb-text max-[68.75rem]:flex-col" data-testid="paywall-soft-demo" data-demo={`V3PaywallSoft.${state}`}>
      <section aria-label="Preview" className="flex w-[min(100%,calc(100dvh_-_140px),640px)] flex-col gap-1.5">
        <div className="flex h-12 items-center gap-2.5">
          <span aria-hidden="true" className="flex size-8 flex-none items-center justify-center bg-cb-accent font-mono text-xs text-cb-accent-fg">E</span>
          <span className="flex-auto">
            Engine <span className="font-mono text-xs text-cb-text-soft">as Topalov · 1200</span>
          </span>
        </div>
        <StaticBoard fen={FEN} label="Kasparov vs Topalov 1999, after 23…Qd6. You play White." orientation="w" />
        <div className="flex h-12 items-center gap-2.5">
          <span aria-hidden="true" className="inline-flex size-8 items-center justify-center rounded-full border border-cb-border-strong bg-cb-fill font-mono text-[0.6875rem] text-cb-text-soft">KO</span>
          <span className="flex-auto">knightowl_88</span>
        </div>
      </section>
      <form
        aria-label="Game setup"
        className="flex w-full max-w-[440px] min-w-0 flex-col border border-cb-border bg-cb-surface"
        onSubmit={(e) => e.preventDefault()}
      >
        <div className="flex flex-col gap-4 p-4">
          <h1 className="m-0 font-serif text-[1.75rem] leading-[1.1] font-normal">New game</h1>
          <Segmented aria-label="Opponent" value="legend" onValueChange={() => {}} fill items={[
            { value: "legend", label: "Legend" },
            { value: "bot", label: "Bot" },
            { value: "friend", label: "Friend" },
            { value: "online", label: "Online" },
          ]} />
          <div className="flex flex-col gap-2 border border-cb-border bg-cb-bg p-3" data-testid="membership-row">
            <span className="text-overline">Coaching membership</span>
            <span className="font-mono text-sm font-medium">{ended ? `ENDED ${ENDED_ON.toUpperCase()}` : `ACTIVE · RENEWS ${ENDED_ON.toUpperCase()}`}</span>
            <span className="text-xs text-cb-text-soft">
              {ended ? "Your free trial has been used. Renew to keep playing." : "Coaching · monthly. Every position is included."}
            </span>
          </div>
          <section aria-labelledby="pu-h" className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-2">
              <h2 id="pu-h" className="text-overline m-0">Your membership includes</h2>
              <Link href="/pricing" className="text-[0.8125rem]">
                {MONTHLY}/month
              </Link>
            </div>
            <ul className="m-0 flex list-none flex-col p-0">
              {FEATURES.map((f) => (
                <li key={f} className="flex items-start gap-2.5 border-t border-cb-border-subtle py-[7px] text-[0.8125rem] leading-[1.4]">
                  <Check />
                  <span>{f}</span>
                </li>
              ))}
            </ul>
          </section>
          <p className="m-0 text-[0.8125rem] text-cb-text-soft">
            One plan, everything included. Your games, reviews and Mistake Bank stay saved if your membership ends.
          </p>
        </div>
        <div className="flex flex-col gap-2 border-t border-cb-border px-4 pt-3 pb-4">
          {ended ? (
            <Button size="lg" block onClick={() => setOpen(true)} data-testid="paywall-soft-play">
              Play · membership ended
            </Button>
          ) : (
            <PlanCta href="/play" size="lg" block icon="none" data-testid="paywall-soft-play">
              Play
            </PlanCta>
          )}
        </div>
      </form>

      <ResponsiveDialog open={open} onOpenChange={setOpen} title="Renew to keep training." sheetHeight="60" data-testid="renew-sheet">
        <div className="flex flex-col gap-3.5">
          <span className="text-overline">Membership ended · {ENDED_ON}</span>
          <p className="m-0 text-cb-text-soft">
            Your free trial has been used. Your games, reviews and Mistake Bank are saved; renew and the coach picks up where you left off.
          </p>
          <div className="flex flex-col gap-1.5">
            <PlanCta href={RENEW_HREF} size="lg" block data-testid="renew-cta">
              Renew · {MONTHLY} / month
            </PlanCta>
            <span className="text-center text-xs text-cb-text-soft">Or {YEARLY} a year. Cancel any time.</span>
          </div>
          <a href="/api/customer-portal" className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border border-cb-border px-3.5 py-3 text-cb-text no-underline hover:bg-cb-fill" data-testid="renew-update-payment">
            <span className="flex flex-col">
              <span className="font-medium">Update payment method</span>
              <span className="text-[0.8125rem] text-cb-text-soft">If your card expired, fix it here.</span>
            </span>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </a>
          <Button variant="text" className="self-center text-cb-text-soft no-underline" onClick={() => setOpen(false)}>
            Not now
          </Button>
        </div>
      </ResponsiveDialog>
    </div>
  );
}
