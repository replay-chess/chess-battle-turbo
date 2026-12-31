"use client";

// The coach's aside (desktop, iPad landscape) and docked sheet (phones, iPad portrait) — phase-07 plan §4.1, §4.2.2:
//   header   side mode: h1 "Ask the coach", "Back to review" (or "Back" on the general thread), the context label;
//            stack mode: the decorative grab handle, the short label ("After 18…Bg3 · vs tal_fan_77") and the real
//            button "Expand conversation" ↔ "Show board" (the sheet is a non-modal region).
//   body     CoachConversation (the only scroller).
//   footer   CoachLimitNote, a notice, the suggested chips, CoachComposer, the counter and the labels row (the quota
//            label from the server, "Included in your membership" hidden at ≤ 620 px tall) — or, in the paywall, the
//            RenewSheet with "Show the engine’s best line" and "Not now".
import Link from "next/link";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useRef, type RefObject } from "react";
import type { CoachSuggestion, PlyView } from "@repo/contracts/http/coach";
import type { SubscriptionReason } from "@repo/contracts/http/codes";
import dynamic from "next/dynamic";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { footerRightLabel, pauseFooter } from "@/lib/coach/copy";
import { chipsDisabled, composerView, footerLabel, limitView, lastQuestion, type CoachState } from "./coachMachine";
import { CoachComposer, ComposerCounter } from "./CoachComposer";
import { CoachConversation, type ConversationProps } from "./CoachConversation";
import { CoachLimitNote } from "./CoachLimitNote";
import { SuggestedQuestions } from "./SuggestedQuestions";

type CoachRenewProps = {
  reason: SubscriptionReason;
  redirectUrl: string;
  onRenew: () => void;
  onEngineLine: (() => void) | null;
  onNotNow: () => void;
  /** The footer's "Renew" after "Not now": brings the sheet back (the screen is otherwise a dead end). */
  onReopen: () => void;
};

// The renew sheet (§4.6) loads with the paywall (a 402, `entitlement:changed`, a lapsed member on load), not with every
// coach screen: its rows are the coach's "Show the engine’s best line" and "Not now" (B26 sublabel).
const CoachRenewSheet = dynamic(() =>
  import("@/components/billing/RenewSheet").then(({ RenewSheet, RenewSheetIcons, NOT_NOW_SUBLABEL }) => {
    function CoachRenew(r: CoachRenewProps) {
      return (
        <RenewSheet
          reason={r.reason}
          redirectUrl={r.redirectUrl}
          onPrimary={r.onRenew}
          from="coach"
          secondary={[
            ...(r.onEngineLine
              ? [
                  {
                    label: "Show the engine’s best line",
                    sublabel: "Engine only, no explanation",
                    onSelect: r.onEngineLine,
                    icon: RenewSheetIcons.engineLine,
                    testId: "renew-engine-line",
                  },
                ]
              : []),
            { label: "Not now", sublabel: NOT_NOW_SUBLABEL, onSelect: r.onNotNow, icon: RenewSheetIcons.later, testId: "renew-not-now", dismiss: "not_now" },
          ]}
        />
      );
    }
    return CoachRenew;
  }),
);

export const NOTICE_COPY = {
  illegal_move: "That move isn’t legal here.",
  gone: "This conversation is no longer available. Reload the page to start again.",
} as const;

export const GENERAL_LABEL = "About your recent games";

/** "After 18…Bg3 · White to move" → "After 18…Bg3". */
function whereOf(label: string): string {
  return label.split(" · ")[0] ?? label;
}

/**
 * The header's context label (§4.2.8, `long`): "Position after 18…Bg3 · your game vs tal_fan_77"; the sheet's short
 * label (V3iPhoneCoach without the design's "60% sheet" note): "After 18…Bg3 · vs tal_fan_77". The general thread:
 * "About your recent games"; a game thread without a position (not ready, analysis failed): "Your game vs tal_fan_77"
 * in both (staging m6: it said "About your recent games").
 */
function label(scope: "game" | "general", plyView: PlyView | null, opponent: string | null, long: boolean): string {
  if (scope === "general") return GENERAL_LABEL;
  if (!plyView) return opponent ? `Your game vs ${opponent}` : "Your game";
  const where = whereOf(plyView.position.label);
  const lead = long && /^after\b/i.test(where) ? `Position after${where.slice(5)}` : where;
  return opponent ? `${lead} · ${long ? "your game " : ""}vs ${opponent}` : lead;
}

export const contextLabel = (scope: "game" | "general", plyView: PlyView | null, opponent: string | null) => label(scope, plyView, opponent, true);
export const sheetLabel = (scope: "game" | "general", plyView: PlyView | null, opponent: string | null) => label(scope, plyView, opponent, false);

export type CoachBack = { label: string; href: string } | { label: string; onBack: () => void };

export interface CoachPanelProps extends ConversationProps {
  state: CoachState;
  /** "Position after 18…Bg3 · your game vs tal_fan_77" / "About your recent games". */
  contextLabel: string;
  /** The sheet's short label ("After 18…Bg3 · vs tal_fan_77"). */
  sheetLabel: string;
  back: CoachBack;
  /** The clock, or null before hydration (relative times render only on the client, never in the server HTML). */
  now: number | null;
  timeZone: string | null;
  suggestions: readonly CoachSuggestion[];
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onInput: (text: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  sheetExpanded: boolean;
  onToggleSheet: () => void;
  renew: CoachRenewProps | null;
}

function BackLink({ back, className }: { back: CoachBack; className?: string }) {
  if ("href" in back) {
    return (
      <Button variant="text" size="sm" asChild className={className}>
        <Link href={back.href} data-testid="coach-back">
          {back.label}
        </Link>
      </Button>
    );
  }
  return (
    <Button variant="text" size="sm" className={className} onClick={back.onBack} data-testid="coach-back">
      {back.label}
    </Button>
  );
}

export function CoachPanel(p: CoachPanelProps) {
  const { state } = p;
  const composer = composerView(state);
  const limit = limitView(state, p.now ?? 0);
  const rightLabel = footerRightLabel({ paywall: state.paywall !== null, paused: limit?.kind === "fair_use", trial: state.quota?.period === "trial" });
  const sheetOpen = state.paywall?.sheetOpen === true && p.renew !== null;
  const period = state.quota?.period ?? "month";
  // "Not now" closes the sheet: focus lands on the footer's Renew, never on <body> (verify-2 UI-6).
  const renewAgain = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(sheetOpen);
  useEffect(() => {
    if (wasOpen.current && !sheetOpen && state.paywall) renewAgain.current?.focus();
    wasOpen.current = sheetOpen;
  }, [sheetOpen, state.paywall]);
  return (
    <section className="co-panel" aria-labelledby="coach-title" data-testid="coach-panel">
      <header className="co-head" data-co-side="">
        <div className="co-head__row">
          <h1 id="coach-title" className="co-h2">
            Ask the coach
          </h1>
          <BackLink back={p.back} className="min-h-9 min-w-11" />
        </div>
        <span className="co-lbl co-head__ctx" data-testid="coach-context-label">
          {p.contextLabel}
        </span>
      </header>
      <div className="co-sheethead" data-co-stack="">
        <div className="co-grab" aria-hidden="true" />
        <div className="co-sheethead__row">
          <span className="co-lbl co-sheethead__lbl">{p.sheetLabel}</span>
          <IconButton
            variant="ghost"
            size="md"
            label={p.sheetExpanded ? "Show board" : "Expand conversation"}
            icon={p.sheetExpanded ? <ChevronDown /> : <ChevronUp />}
            aria-expanded={p.sheetExpanded}
            onClick={p.onToggleSheet}
            data-testid="coach-sheet-toggle"
          />
        </div>
      </div>
      <CoachConversation {...p} />
      <div className="co-foot" data-testid="coach-footer">
        {sheetOpen && p.renew ? (
          <CoachRenewSheet {...p.renew} />
        ) : (
          <>
            {limit ? <CoachLimitNote view={limit} period={period} timeZone={p.timeZone} /> : null}
            {state.notice ? (
              <Banner tone="info" layout="note" data-testid="coach-notice">
                {NOTICE_COPY[state.notice]}
              </Banner>
            ) : null}
            <SuggestedQuestions suggestions={p.suggestions} disabled={chipsDisabled(state)} onPick={p.onPick} />
            <CoachComposer
              value={state.draft}
              scope={state.scope}
              inputDisabled={composer.inputDisabled}
              sendEnabled={composer.sendEnabled}
              mode={composer.mode}
              placeholder={composer.placeholder}
              inputRef={p.inputRef}
              onChange={p.onInput}
              onSubmit={p.onSubmit}
              onStop={p.onStop}
              onRecall={() => lastQuestion(state)}
            />
            <ComposerCounter length={state.draft.length} />
            <div className="co-labels">
              <span className="co-lbl" data-testid="coach-quota-label">
                {limit?.kind === "fair_use" && p.now !== null
                  ? pauseFooter({ resetsAt: limit.resetsAt, now: new Date(p.now), timeZone: p.timeZone, scope: limit.scope, period })
                  : footerLabel(state)}
              </span>
              {state.paywall && !sheetOpen && p.renew ? (
                <Button ref={renewAgain} variant="text" size="sm" className="co-renew" onClick={p.renew.onReopen} data-testid="coach-renew-again">
                  Renew
                </Button>
              ) : rightLabel ? (
                <span className="co-lbl co-tall">{rightLabel}</span>
              ) : null}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
