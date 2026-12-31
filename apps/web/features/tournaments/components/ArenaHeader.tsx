"use client";
// The live arena's header (phase-12 plan §4.4 "Layout per device"): eyebrow "Live arena · Blitz 5+3 · Opera Game" (the
// current slot's label) with the live dot, the title, "Ends in 18:42" (`role=timer`; amber "Ends in · last games" under
// 2 minutes; "Arena closed" once `endsAt` passed) and [Leave Arena]. Phones: the compact row (name + ENDS IN); the shell's
// Back goes to /tournaments.
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { TOURNAMENT_BUTTONS as B, TOURNAMENT_HEADINGS as H } from "../copy";
import { CountdownTimer, useMsLeft } from "./CountdownTimer";

export const ENDING_SOON_MS = 120_000;

export type ArenaHeaderProps = {
  eyebrow: string;
  title: string;
  /** Server clock. */
  endsAt: number | null;
  serverNow?: number | null;
  frozenNow?: number;
};

export function ArenaHeader({ eyebrow, title, endsAt, serverNow, frozenNow }: ArenaHeaderProps) {
  const left = useMsLeft(endsAt, { serverNow, frozenNow });
  const warn = left !== null && left < ENDING_SOON_MS;
  return (
    <header className="tn-head" data-testid="arena-header">
      <div className="tn-head__tt">
        <span className="tn-lbl tn-short-hide">
          <span className="tn-row-gap" style={{ gap: 8 }}>
            <span className="tn-ldot" aria-hidden="true" />
            {eyebrow}
          </span>
        </span>
        <h1 className="tn-h1 tn-clamp">{title}</h1>
      </div>
      <div className="tn-head__end">
        <div className="tn-ends" data-warn={warn ? "" : undefined}>
          <span className="tn-lbl">{warn ? H.endsInLast : H.endsIn}</span>
          <CountdownTimer target={endsAt} serverNow={serverNow} frozenNow={frozenNow} format="clock" className="tn-ends__t" data-testid="arena-ends" />
        </div>
        <Link className={`${buttonVariants({ variant: "text" })} tn-desk`} href="/tournaments" data-testid="arena-leave">
          {B.leaveArena}
        </Link>
      </div>
    </header>
  );
}
