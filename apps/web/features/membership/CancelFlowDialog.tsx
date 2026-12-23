"use client";

// The Cancel membership dialog (phase-10 plan §4.17, §5.2 "Cancel modal", §8.5; board DR/V4CancelSub.dc.html). Steps
// in the URL (`?modal=cancel&step=offer|reason`): `offer` (paid: Pause for a month when pause-eligible, Yearly at
// $4.17 a month for monthly members; a lifetime member has nothing to cancel), `trial_offer`, `reason` (8 reasons, required; a comment ≤ 1000), then
// `submitting` → `done` / `trial_done` / `error`; Pause instead → `paused`. If no offer applies the flow opens at
// `reason` ("Step 1 of 1"). The step heading takes focus on every step change. Not optimistic: answers go into the
// membership cache. Loaded with next/dynamic when opened (§9.4).
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleCheck } from "lucide-react";
import type { MembershipView } from "@repo/contracts/http/billing";
import { CANCEL_COMMENT_MAX, CANCEL_FEEDBACK_VALUES, type CancelFeedback } from "@repo/contracts/http/billing.plain";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { ResponsiveDialog } from "@/components/ui/responsive-dialog";
import { ApiError } from "@/lib/api/errors";
import { cancelFlowEntry } from "@/lib/billing/membership-view";
import { addMonthsUtc } from "@/lib/billing/pause-rules";
import { trackSettings } from "@/features/settings/telemetry";
import {
  CANCEL,
  CANCEL_REASON_LABELS,
  PAUSE_ERRORS,
  cancelDoneText,
  cancelKeepNote,
  cancelOfferBody,
  cancelStepLabel,
  cancelTitle,
  pauseOfferBody,
  pausedDoneText,
  trialOfferBody,
  type DateCtx,
} from "./copy";
import { adoptMembership, cancelMembership, newIdempotencyKey, pauseMembership } from "./data";

export const CANCEL_STATES = ["offer", "reason", "submitting", "error", "done", "paused", "trial_offer", "trial_done"] as const;
export type CancelState = (typeof CANCEL_STATES)[number];

export type CancelFlowDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  view: MembershipView;
  ctx: DateCtx;
  /** The step in the URL (`?step=`); the dialog asks to change it. */
  step: "offer" | "reason" | null;
  onStepChange: (step: "offer" | "reason") => void;
  /** "Switch to yearly" from the offer: opens the switch dialog. */
  onSwitchYearly: () => void;
  /** The member's saved-mistakes count, for the offer text (null: unknown). */
  mistakes: number | null;
  /** Demo route: a fixed state on fixtures (no requests). */
  demo?: { state: CancelState; reason?: CancelFeedback | null };
};

export function CancelFlowDialog({ open, onOpenChange, view, ctx, step, onStepChange, onSwitchYearly, mistakes, demo }: CancelFlowDialogProps) {
  const qc = useQueryClient();
  const entry = cancelFlowEntry(view);
  const trial = view.state === "trial" || entry?.step === "trial_offer";
  const hasOffer = !!entry && (entry.offers.pause || entry.offers.yearly || trial);
  const [reason, setReason] = useState<CancelFeedback | null>(demo?.reason ?? null);
  const [comment, setComment] = useState("");
  const [pauseKey] = useState(newIdempotencyKey);
  const [result, setResult] = useState<MembershipView | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const cancel = useMutation({
    mutationFn: () => cancelMembership({ feedback: reason!, comment: comment.trim() || undefined, offerShown: entry?.offerShown ?? "none" }),
    meta: { errorUi: "inline", paywall: "inline" },
    onSuccess: (data) => {
      adoptMembership(qc, data.membership);
      setResult(data.membership);
    },
    onError: () => trackSettings("cancel_failed", { step: "submitting" }),
  });
  const pause = useMutation({
    mutationFn: () => pauseMembership(pauseKey),
    meta: { errorUi: "inline", paywall: "inline" },
    onSuccess: (data) => {
      adoptMembership(qc, data.membership);
      setResult(data.membership);
    },
    onError: () => trackSettings("cancel_failed", { step: "offer" }),
  });

  const urlStep = step ?? (entry && entry.step !== "trial_offer" ? entry.step : "offer");
  let state: CancelState;
  if (demo) state = demo.state;
  else if (pause.isSuccess) state = "paused";
  else if (cancel.isSuccess) state = trial ? "trial_done" : "done";
  else if (cancel.isPending) state = "submitting";
  else if (cancel.isError) state = "error";
  else if (trial && urlStep !== "reason") state = "trial_offer";
  else if (!hasOffer || urlStep === "reason") state = "reason";
  else state = "offer";

  const stepKey = state === "offer" || state === "trial_offer" || state === "reason" ? state : null;
  // The step heading takes focus on each step change (keyboard users hear the new step).
  useEffect(() => {
    if (!open) return;
    // After the dialog's own initial focus (Radix focuses on mount, in a parent effect that runs after this one).
    const id = requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
  }, [open, state]);

  const close = (next: boolean) => {
    if (!next && stepKey) trackSettings("cancel_abandoned", { step: stepKey });
    onOpenChange(next);
  };

  const periodEnd = view.periodEnd;
  const pauseFrom = periodEnd;
  const pauseUntil = periodEnd ? addMonthsUtc(new Date(periodEnd), 1).toISOString() : null;
  const pauseError = pause.error instanceof ApiError ? (PAUSE_ERRORS[pause.error.reason ?? ""] ?? pause.error.message) : pause.isError ? CANCEL.error : null;
  const resultView = result ?? view;
  const titleStep = state === "submitting" || state === "error" ? "reason" : state;

  return (
    <ResponsiveDialog open={open} onOpenChange={close} title={cancelTitle(titleStep, trial)} size="lg" sheetHeight="auto" data-testid="mb-cancel-dialog">
      <div className="mb-dlg" data-state={state}>
        {stepKey || state === "submitting" || state === "error" ? (
          <h3 ref={headingRef} tabIndex={-1} className="mb-label mb-step" data-testid="mb-cancel-step">
            {cancelStepLabel(stepKey === "offer" || stepKey === "trial_offer" ? stepKey : "reason", hasOffer)}
          </h3>
        ) : (
          // The done states' focus target: not a second heading under the dialog's own title (verify-2 UI N6).
          <p ref={headingRef as React.Ref<HTMLParagraphElement>} tabIndex={-1} className="sr-only mb-step">
            {cancelTitle(state === "trial_done" ? "trial_done" : state === "paused" ? "paused" : "done", trial)}
          </p>
        )}

        {state === "trial_offer" ? <p className="m-0">{trialOfferBody(view.trial.endsAt, ctx)}</p> : null}

        {state === "offer" ? (
          <>
            <p className="m-0">{cancelOfferBody(periodEnd, mistakes, ctx)}</p>
            <div className="mb-offers">
              {entry?.offers.pause ? (
                <div className="mb-card" data-testid="mb-offer-pause">
                  <span className="font-medium">{CANCEL.pauseTitle}</span>
                  <span className="text-sm text-cb-text-soft">{pauseOfferBody(pauseFrom, pauseUntil, ctx)}</span>
                  <Button
                    variant="secondary"
                    size="lg"
                    loading={pause.isPending}
                    loadingLabel={CANCEL.pausing}
                    onClick={() => {
                      if (demo) return;
                      trackSettings("cancel_offer_taken", { offer: "pause" });
                      pause.mutate();
                    }}
                    data-testid="mb-pause"
                  >
                    {CANCEL.pauseCta}
                  </Button>
                </div>
              ) : null}
              {entry?.offers.yearly ? (
                <div className="mb-card" data-testid="mb-offer-yearly">
                  <span className="font-medium">{CANCEL.yearlyTitle}</span>
                  <span className="text-sm text-cb-text-soft">{CANCEL.yearlyBody}</span>
                  <Button
                    variant="primary"
                    size="lg"
                    onClick={() => {
                      trackSettings("cancel_offer_taken", { offer: "yearly" });
                      onSwitchYearly();
                    }}
                  >
                    {CANCEL.yearlyCta}
                  </Button>
                </div>
              ) : null}
            </div>
            {pauseError ? (
              <Banner tone="bad" layout="note" live="assertive" data-testid="mb-pause-error">
                {pauseError}
              </Banner>
            ) : null}
          </>
        ) : null}

        {state === "reason" || state === "submitting" || state === "error" ? (
          <>
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-2 font-medium">
                {CANCEL.reasonLegend} <span className="font-normal text-cb-text-soft">{CANCEL.required}</span>
              </legend>
              <div role="radiogroup" aria-required="true" aria-label={CANCEL.reasonLegend} className="mb-reasons">
                {CANCEL_FEEDBACK_VALUES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={reason === value}
                    className="mb-radio"
                    disabled={state === "submitting"}
                    onClick={() => {
                      setReason(value);
                      trackSettings("cancel_reason_selected", { reason: value });
                    }}
                    data-testid={`mb-reason-${value}`}
                  >
                    <span className="mb-dot" aria-hidden="true" />
                    <span>{CANCEL_REASON_LABELS[value]}</span>
                  </button>
                ))}
              </div>
            </fieldset>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="mb-cancel-comment" className="text-[0.8125rem] font-medium">
                {CANCEL.commentLabel} <span className="font-normal text-cb-text-soft">{CANCEL.optional}</span>
              </label>
              <textarea
                id="mb-cancel-comment"
                className="mb-textarea"
                rows={2}
                maxLength={CANCEL_COMMENT_MAX}
                placeholder={CANCEL.commentPlaceholder}
                value={comment}
                disabled={state === "submitting"}
                onChange={(e) => setComment(e.target.value)}
              />
            </div>
            <span className="text-sm text-cb-text-soft" data-testid="mb-keep-note">
              {cancelKeepNote(view, trial, ctx)}
            </span>
            {state === "error" ? (
              <Banner tone="bad" layout="note" live="assertive" data-testid="mb-cancel-error">
                {CANCEL.error}
              </Banner>
            ) : null}
          </>
        ) : null}

        {state === "done" || state === "trial_done" ? (
          <div className="flex flex-col gap-2.5" data-testid="mb-cancel-done">
            <span className="text-[1.125rem]">{cancelTitle(state, trial)}</span>
            <span className="text-cb-text-soft">{cancelDoneText(resultView, state === "trial_done", ctx)}</span>
          </div>
        ) : null}

        {state === "paused" ? (
          <div className="flex flex-col items-start gap-2.5" data-testid="mb-cancel-paused">
            <CircleCheck aria-hidden="true" className="size-6 text-cb-good" />
            <span className="text-[1.125rem]">{pausedDoneText(resultView.pause, ctx).lead}</span>
            <span className="text-cb-text-soft">{pausedDoneText(resultView.pause, ctx).detail}</span>
          </div>
        ) : null}

        <div className="mb-foot">
          {state === "offer" || state === "trial_offer" ? (
            <>
              <Button
                variant="text"
                size="lg"
                onClick={() => {
                  trackSettings("cancel_continue_clicked", {});
                  onStepChange("reason");
                }}
                data-testid="mb-cancel-continue"
              >
                {CANCEL.continue}
              </Button>
              <Button variant="primary" size="lg" onClick={() => close(false)} data-testid="mb-cancel-keep">
                {trial ? CANCEL.keepTrial : CANCEL.keep}
              </Button>
            </>
          ) : null}
          {state === "reason" || state === "submitting" || state === "error" ? (
            <>
              <Button
                variant="danger-outline"
                size="lg"
                disabled={!reason}
                loading={state === "submitting"}
                loadingLabel={CANCEL.submitting}
                onClick={() => {
                  if (demo || !reason) return;
                  if (state === "error") cancel.reset();
                  cancel.mutate();
                }}
                data-testid="mb-cancel-confirm"
              >
                {state === "error" ? CANCEL.tryAgain : CANCEL.confirm}
              </Button>
              <Button variant="primary" size="lg" onClick={() => close(false)} data-testid="mb-cancel-keep">
                {trial ? CANCEL.keepTrial : CANCEL.keep}
              </Button>
            </>
          ) : null}
          {state === "done" || state === "trial_done" || state === "paused" ? (
            <Button variant="primary" size="lg" onClick={() => onOpenChange(false)} data-testid="mb-cancel-back">
              {CANCEL.back}
            </Button>
          ) : null}
        </div>
      </div>
    </ResponsiveDialog>
  );
}

export default CancelFlowDialog;
