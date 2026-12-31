"use client";

// The Switch plan dialog (phase-10 plan §4.16, §5.2 "Switch modal", §8.3; board DR/V4PlanSwitch.dc.html). A dialog on
// desktop and iPad landscape, a bottom sheet on phones (ResponsiveDialog). States: loading_preview → preview (the
// provider's exact amount, when it has one; never a client recomputation) | preview_unavailable (the local estimate,
// §8.3: "About $X today", the exact amount on the receipt; the normal upgrade state with a provider that has no
// proration preview, which answers `preview: null`, and the fallback on a 4 s timeout / 5xx) | downgrade (yearly → monthly at renewal, no preview call) | trial (nothing today, no preview call) |
// same_plan (disabled) | confirming | error (402 payment_update_required, 409 payment_declined with the provider's
// message) | done. The amount region is `aria-live=polite`. Loaded with next/dynamic when opened (§9.4).
import { markLeaving } from "@/lib/analytics/posthog-client";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck } from "lucide-react";
import type { ChangePlanData, MembershipView, PlanChangePreviewData } from "@repo/contracts/http/billing";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { ResponsiveDialog } from "@/components/ui/responsive-dialog";
import { ApiError } from "@/lib/api/errors";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { estimateProration } from "@/lib/billing/proration-estimate";
import { formatCents } from "@/lib/billing/format";
import { trackSettings } from "@/features/settings/telemetry";
import {
  SWITCH,
  switchCta,
  switchDoneText,
  switchDoneTitle,
  switchDowngradeText,
  switchErrorText,
  switchPreviewNote,
  switchEstimateText,
  switchTrialText,
  type DateCtx,
} from "./copy";
import { adoptMembership, changePlan, newIdempotencyKey, previewQuery, type SwitchTarget } from "./data";

export const SWITCH_STATES = ["preview", "loading_preview", "preview_unavailable", "downgrade", "same_plan", "confirming", "error", "done", "trial"] as const;
export type SwitchState = (typeof SWITCH_STATES)[number];

export type PlanSwitchDemo = { state: SwitchState; preview?: PlanChangePreviewData | null; error?: { code: string; message: string } | null };

export type PlanSwitchDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  view: MembershipView;
  to: SwitchTarget;
  ctx: DateCtx;
  /** The card line ("Visa ending 4242") for the done text, when the billing card loaded. */
  card: string | null;
  /** `?modal=switch-plan&step=done` after a provider payment page (3DS): open on `done`. */
  returned?: boolean;
  onUpdatePayment: () => void;
  /** Demo route: a fixed state on fixtures (no requests). */
  demo?: PlanSwitchDemo;
};

type Kind = "same" | "trial" | "downgrade" | "upgrade";

function kindOf(view: MembershipView, target: SwitchTarget): Kind {
  const current = view.plan.key;
  if (current === target) return "same";
  if (view.trial.active) return "trial";
  if (current === "yearly" && target === "monthly") return "downgrade";
  return "upgrade";
}

function localEstimate(view: MembershipView, target: SwitchTarget, now: Date) {
  if (!view.periodEnd || view.plan.priceCents === null) return null;
  return estimateProration({
    currentPriceCents: view.plan.priceCents,
    currentInterval: view.plan.interval ?? "month",
    targetPriceCents: BILLING_PLANS[target].priceCents,
    periodEnd: new Date(view.periodEnd),
    now,
  });
}

function PlanRadio({ target, checked, current, onSelect }: { target: SwitchTarget; checked: boolean; current: boolean; onSelect: () => void }) {
  const yearly = target === "yearly";
  return (
    <button type="button" role="radio" aria-checked={checked} className="mb-radio" onClick={onSelect} data-testid={`mb-switch-${target}`}>
      <span className="mb-dot" aria-hidden="true" />
      <span className="flex min-w-0 flex-col leading-[1.35]">
        <span className="font-medium">
          {yearly ? SWITCH.yearlyName : SWITCH.monthlyName}
          {current ? <span className="mb-pill ml-1.5">{SWITCH.current}</span> : null}
        </span>
        <span className="text-sm text-cb-text-soft">{yearly ? SWITCH.yearlyDesc : SWITCH.monthlyDesc}</span>
      </span>
      <span className="mb-num text-[1.0625rem]">{yearly ? SWITCH.yearlyPrice : SWITCH.monthlyPrice}</span>
    </button>
  );
}

export function PlanSwitchDialog({ open, onOpenChange, view, to, ctx, card, returned = false, onUpdatePayment, demo }: PlanSwitchDialogProps) {
  const qc = useQueryClient();
  const [target, setTarget] = useState<SwitchTarget>(to);
  const [key] = useState(newIdempotencyKey);
  const [done, setDone] = useState<ChangePlanData | null>(null);
  const now = ctx.now ?? new Date();
  const kind = kindOf(view, target);

  const preview = useQuery({ ...previewQuery(target), enabled: open && !demo && kind === "upgrade" && !returned && !done });
  const confirm = useMutation({
    mutationFn: () => changePlan(target, key),
    meta: { errorUi: "inline", paywall: "inline" },
    onSuccess: (data) => {
      adoptMembership(qc, data.membership);
      if (data.paymentLink) {
        markLeaving(); // fix-r29: this dialog's events leave before the page does
        window.location.assign(data.paymentLink);
        return;
      }
      setDone(data);
    },
    onError: (err) => trackSettings("plan_switch_failed", { code: err instanceof ApiError ? err.code.slice(0, 40) : "network" }),
  });

  // The state the board names, from the requests (or the demo's fixed state).
  let state: SwitchState;
  if (demo) state = demo.state;
  else if (returned || done) state = "done";
  else if (confirm.isPending) state = "confirming";
  else if (confirm.isError) state = "error";
  else if (kind === "same") state = "same_plan";
  else if (kind === "trial") state = "trial";
  else if (kind === "downgrade") state = "downgrade";
  else if (preview.isPending) state = "loading_preview";
  // No exact amount (an error, or the provider's answer without a preview): the estimate.
  else if (preview.isError || !preview.data?.preview) state = "preview_unavailable";
  else state = "preview";

  const previewData = demo ? (demo.preview ?? null) : (preview.data ?? null);
  const estimate = localEstimate(view, target, now);
  // The server's estimate when it sent one (same formula, its clock), else the local one.
  const estimateCents = previewData?.estimate?.amountCents ?? estimate?.estimateCents ?? null;
  const estimateText = switchEstimateText(estimate?.creditDollarsRounded ?? 0, target, estimateCents);
  const charge = previewData?.preview?.immediateChargeCents ?? null;
  const targetPrice = BILLING_PLANS[target].priceCents;
  const credit = charge !== null ? Math.max(0, targetPrice - charge) : null;
  const err = demo?.error ?? (confirm.error instanceof ApiError ? { code: confirm.error.code, message: confirm.error.message } : confirm.isError ? { code: "network", message: "" } : null);
  const needsPayment = err?.code === "payment_update_required";
  const declined = err && err.code === "conflict" && confirm.error instanceof ApiError && confirm.error.reason === "payment_declined" ? err.message : null;

  const title = state === "done" ? switchDoneTitle(target) : SWITCH.title;
  const ctaKind = kind === "trial" ? "trial" : kind === "downgrade" ? "downgrade" : state === "preview_unavailable" ? "upgrade_estimate" : "upgrade_preview";
  const amount = charge !== null ? formatCents(charge) : null;
  const ctaDisabled = state === "same_plan" || state === "loading_preview" || state === "confirming";
  const doneText = switchDoneText({
    to: target,
    trial: view.trial.active,
    amount,
    card,
    nextRenewal: done?.membership.periodEnd ?? previewData?.preview?.newPlan.nextBillingDate ?? view.periodEnd,
    ctx,
  });

  // One `plan_switch_previewed` per dialog once the amount (or its absence) is known.
  const previewed = useRef(false);
  useEffect(() => {
    if (demo || previewed.current || (state !== "preview" && state !== "preview_unavailable")) return;
    previewed.current = true;
    trackSettings("plan_switch_previewed", { to: target, amountCents: charge, unavailable: state === "preview_unavailable" });
  }, [demo, state, target, charge]);

  const close = (next: boolean) => {
    if (!next && state !== "done" && state !== "confirming") trackSettings("plan_switch_kept_current", {});
    onOpenChange(next);
  };

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={close}
      // §4.16: the "Membership" eyebrow above the title, as the board draws it (verify-1 UI 17).
      title={
        <span className="flex flex-col items-start gap-1.5">
          <span className="text-overline" data-testid="mb-switch-eyebrow">
            Membership
          </span>
          <span>{title}</span>
        </span>
      }
      size="md"
      sheetHeight="auto"
      data-testid="mb-switch-dialog"
    >
      <div className="mb-dlg" data-state={state}>
        {state !== "done" ? (
          <>
            <div role="radiogroup" aria-label="Plan" className="flex flex-col gap-2">
              {(["monthly", "yearly"] as const).map((p) => (
                <PlanRadio key={p} target={p} checked={target === p} current={view.plan.key === p} onSelect={() => setTarget(p)} />
              ))}
            </div>
            <div className="mb-card mb-amount" role="status" aria-live="polite" aria-busy={state === "loading_preview" || undefined} data-testid="mb-switch-amount">
              {state === "loading_preview" ? (
                <>
                  <span className="flex items-center gap-2 text-cb-text-soft">
                    <span aria-hidden="true" className="inline-block size-3.5 animate-rc-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none" />
                    {SWITCH.loading}
                  </span>
                  <span className="mb-sk block h-3 w-[70%]" />
                  <span className="mb-sk block h-3 w-1/2" />
                </>
              ) : null}
              {(state === "preview" || ((state === "confirming" || state === "error") && kind === "upgrade" && charge !== null)) && charge !== null ? (
                <>
                  <span className="mb-label">{SWITCH.dueToday}</span>
                  <span className="mb-num text-[2rem] leading-none" data-testid="mb-switch-due">
                    {formatCents(charge)}
                  </span>
                  <div className="mb-lines">
                    <span>{target === "yearly" ? "Coaching · yearly" : "Coaching · monthly"}</span>
                    <span className="mb-num">{formatCents(targetPrice)}</span>
                    {credit ? (
                      <>
                        <span className="text-cb-text-soft">
                          Unused {view.plan.interval === "year" ? "yearly" : "monthly"} time{estimate ? `, ${estimate.unusedDays} days` : ""}
                        </span>
                        <span className="mb-num text-cb-text-soft">{formatCents(-credit)}</span>
                      </>
                    ) : null}
                    <span className="mb-total">{SWITCH.totalToday}</span>
                    <span className="mb-num mb-total">{formatCents(charge)}</span>
                  </div>
                  <span className="text-sm text-cb-text-soft">{switchPreviewNote(previewData?.preview?.newPlan.nextBillingDate ?? null, ctx)}</span>
                </>
              ) : null}
              {state === "trial" ? (
                <>
                  <span className="mb-label">{SWITCH.nothingToday}</span>
                  <span>{switchTrialText(view.trial.endsAt, target, ctx).body}</span>
                  <span className="text-sm text-cb-text-soft">{switchTrialText(view.trial.endsAt, target, ctx).note}</span>
                </>
              ) : null}
              {state === "downgrade" ? (
                <>
                  <span className="mb-label">{SWITCH.nothingToday}</span>
                  <span>{switchDowngradeText(view.periodEnd, ctx).body}</span>
                  <span className="text-sm text-cb-text-soft">{switchDowngradeText(view.periodEnd, ctx).note}</span>
                </>
              ) : null}
              {state === "preview_unavailable" ? (
                <>
                  <span className="mb-label">{SWITCH.dueToday}</span>
                  <span className="mb-num text-[1.375rem] leading-tight" data-testid="mb-switch-estimate">
                    {estimateText.amount}
                  </span>
                  <span className="text-sm text-cb-text-soft">{estimateText.body}</span>
                </>
              ) : null}
              {state === "same_plan" ? <span>{SWITCH.samePlan}</span> : null}
              {state === "confirming" && charge === null ? <span>{SWITCH.confirming}</span> : null}
            </div>
            {state === "error" ? (
              <Banner
                tone="bad"
                layout="note"
                live="assertive"
                data-testid="mb-switch-error"
                action={
                  needsPayment ? (
                    <Button variant="secondary" size="sm" onClick={onUpdatePayment}>
                      {SWITCH.updatePayment}
                    </Button>
                  ) : undefined
                }
              >
                {needsPayment ? SWITCH.paymentUpdateRequired : declined ? `${switchErrorText(view.plan.interval)} ${declined}` : switchErrorText(view.plan.interval)}
              </Banner>
            ) : null}
          </>
        ) : (
          <div className="flex flex-col items-start gap-2.5" data-testid="mb-switch-done">
            <CircleCheck aria-hidden="true" className="size-6 text-cb-good" />
            <span className="text-[1.125rem]">{doneText.lead}</span>
            <span className="text-cb-text-soft">{doneText.detail}</span>
          </div>
        )}
        <div className="mb-foot">
          {state === "done" ? (
            <Button variant="primary" size="lg" onClick={() => onOpenChange(false)} data-testid="mb-switch-close">
              {SWITCH.done}
            </Button>
          ) : (
            <>
              <Button variant="secondary" size="lg" onClick={() => close(false)}>
                {SWITCH.keepCurrent}
              </Button>
              <Button
                variant="primary"
                size="lg"
                disabled={ctaDisabled}
                loading={state === "confirming"}
                onClick={() => {
                  if (demo) return;
                  if (state === "error") confirm.reset();
                  confirm.mutate();
                }}
                data-testid="mb-switch-confirm"
              >
                {state === "error" ? SWITCH.tryAgain : switchCta(ctaKind, amount, target)}
              </Button>
            </>
          )}
        </div>
      </div>
    </ResponsiveDialog>
  );
}

export default PlanSwitchDialog;
