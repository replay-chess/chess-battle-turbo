"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { toast } from "sonner";
import {
  ArrowRight,
  ArrowUpRight,
  Ban,
  CalendarClock,
  CreditCard,
  LifeBuoy,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useUserStore } from "@/lib/stores";
import type { StoreSubscription } from "@/lib/stores";
import { storeBillingCopy } from "@/lib/billing/stores/copy";
import { storeOf, type StoreId } from "@/lib/billing/stores/ids";
import { billingPortalAvailable } from "@/lib/stores/user-store-rules";
import {
  BILLING_PLANS,
  LIFETIME_PRODUCT,
  PLAN_NAME,
  describePlanPrice,
  formatPrice,
  monthlyEquivalentCents,
  yearlySavings,
  type PlanKey,
} from "@/lib/billing/plans";
import type { EntitlementSummary } from "@/lib/billing/entitlement-rules";
import {
  CANCELLATION_FEEDBACK_LABELS,
  CANCELLATION_FEEDBACK_VALUES,
  availablePlanChanges,
  formatMembershipDate,
  formatMinorUnits,
  mergeEntitlementIntoStore,
  type CancellationFeedbackValue,
  type CurrentPlanKey,
  type PlanChange,
  type PlanChangePreview,
} from "@/lib/billing/subscription-action-rules";
import {
  BILLING_BY_SUPPORT,
  BILLING_BY_SUPPORT_LEAD,
  LIFETIME_COPY,
  periodEndPassed,
  renewalLabel,
  RENEWAL_BEING_CONFIRMED,
  RENEWAL_UNCONFIRMED,
  SUPPORT_EMAIL,
  trialMembershipCopy,
} from "@/lib/billing/copy";
import { CTA_PENDING_LABEL } from "@/components/billing/PlanCta";
import { useStartCheckout } from "@/lib/api/mutations/billing";
import { MembershipModal } from "./MembershipModal";
import { chromeClass, useChrome } from "@/components/shell/chrome-context";

const EASE = [0.22, 1, 0.36, 1] as const;
const SAVINGS = yearlySavings();
const YEARLY_PER_MONTH = formatPrice(monthlyEquivalentCents(BILLING_PLANS.yearly));
const SANS = { fontFamily: "'Geist', sans-serif" } as const;
const SERIF = { fontFamily: "'Instrument Serif', serif" } as const;
const MONO = { fontFamily: "'Geist Mono', monospace" } as const;

/** What the section needs from the store, flattened. */
interface MembershipView {
  entitled: boolean;
  /** The App Store or Google Play bills it: nothing here can change it. */
  store: StoreId | null;
  planKey: CurrentPlanKey;
  interval: "month" | "year" | null;
  priceCents: number | null;
  status: string | null;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  trial: StoreSubscription["trial"] | null;
}

function viewFromStore(subscription: StoreSubscription | null): MembershipView {
  const details = subscription?.subscription;
  return {
    entitled: subscription?.entitled ?? subscription?.plan === "player",
    store: storeOf(details?.id),
    planKey: details?.planKey ?? null,
    interval: details?.interval ?? null,
    priceCents: details?.priceCents ?? null,
    status: details?.status ?? subscription?.status ?? null,
    periodEnd: subscription?.currentPeriodEnd ?? details?.nextBillingDate ?? null,
    cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
    trial: subscription?.trial ?? null,
  };
}

interface ScheduledChange {
  productId: string;
  planKey: CurrentPlanKey;
  effectiveAt: string;
}

interface ActionResponse {
  entitlement?: EntitlementSummary;
  message?: string;
  scheduledChange?: ScheduledChange | null;
  paymentLink?: string | null;
  error?: string;
  code?: string;
}

class ApiError extends Error {
  code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

async function requestJson<T extends { error?: string; code?: string }>(
  url: string,
  init: { method: "GET" | "POST" | "DELETE"; body?: unknown },
): Promise<T> {
  const res = await fetch(url, {
    method: init.method,
    headers: init.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T;
  if (!res.ok) {
    throw new ApiError(
      typeof data.error === "string" && data.error ? data.error : res.statusText || "Request failed",
      data.code,
    );
  }
  return data;
}

type Modal = { kind: "change"; change: PlanChange } | { kind: "cancel" } | null;

export function MembershipSection() {
  const subscription = useUserStore((s) => s.subscription);
  const fetchSubscription = useUserStore((s) => s.fetchSubscription);
  const requested = useRef(false);
  const rootRef = useRef<HTMLElement>(null);
  const chrome = useChrome();

  const [modal, setModal] = useState<Modal>(null);
  const [pending, setPending] = useState<string | null>(null);
  // From POST /api/billing/refresh (the one provider read for a viewer, P1-18); an action response overrides it.
  const storedScheduledChange = useUserStore((s) => s.scheduledChange);
  const [actionScheduledChange, setScheduledChange] = useState<ScheduledChange | null | undefined>(undefined);
  const scheduledChange: ScheduledChange | null =
    actionScheduledChange !== undefined ? actionScheduledChange : ((storedScheduledChange as ScheduledChange | null | undefined) ?? null);
  const [preview, setPreview] = useState<PlanChangePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [feedback, setFeedback] = useState<CancellationFeedbackValue | "">("");
  const [comment, setComment] = useState("");
  const [modalError, setModalError] = useState<string | null>(null);

  const view = viewFromStore(subscription);
  const busy = pending !== null;
  const lifetimeCheckout = useStartCheckout();

  // The store only knows about the subscription once something fetched it.
  useEffect(() => {
    if (subscription === null && !requested.current) {
      requested.current = true;
      void fetchSubscription();
    }
  }, [subscription, fetchSubscription]);

  // A scheduled downgrade is not part of the entitlement summary: it comes with a billing refresh (POST, rate
  // limited). A yearly member whose store was filled from /api/me (no refresh yet) asks for one refresh here.
  const scheduledRequested = useRef(false);
  useEffect(() => {
    if (!view.entitled || view.planKey !== "yearly") return;
    if (storedScheduledChange !== undefined || requested.current || scheduledRequested.current) return;
    scheduledRequested.current = true;
    void fetchSubscription();
  }, [view.entitled, view.planKey, storedScheduledChange, fetchSubscription]);

  // The profile loads asynchronously, so the browser's own hash scroll fires
  // before this section exists.
  useEffect(() => {
    if (typeof window === "undefined" || window.location.hash !== "#membership") return;
    const timer = window.setTimeout(() => {
      rootRef.current?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, []);

  function applyResponse(data: ActionResponse) {
    if (data.entitlement) {
      const current = useUserStore.getState().subscription;
      useUserStore.getState().setSubscription(mergeEntitlementIntoStore(current, data.entitlement));
    }
    if (data.scheduledChange !== undefined) {
      setScheduledChange(data.scheduledChange);
    }
    // Reconcile customer/product IDs that the entitlement does not carry.
    void fetchSubscription();
  }

  function describeError(err: unknown): string {
    return err instanceof Error && err.message ? err.message : "Something went wrong. Please try again.";
  }

  async function runAction(
    id: string,
    request: () => Promise<ActionResponse>,
    options: { successToast?: string; closeModal?: boolean } = {},
  ) {
    setPending(id);
    setModalError(null);
    try {
      const data = await request();
      applyResponse(data);
      if (data.paymentLink) {
        window.open(data.paymentLink, "_blank", "noopener,noreferrer");
        toast.info("Complete the payment in the new tab to finish switching plans.");
      } else {
        toast.success(options.successToast ?? data.message ?? "Done");
      }
      if (options.closeModal !== false) closeModal();
    } catch (err) {
      if (err instanceof ApiError && err.code === "refresh_failed") {
        // The change went through; the follow-up read did not.
        toast.success("Change saved. Refreshing your membership…");
        void fetchSubscription();
        closeModal();
      } else if (modal) {
        setModalError(describeError(err));
      } else {
        toast.error(describeError(err));
      }
    } finally {
      setPending(null);
    }
  }

  function closeModal() {
    setModal(null);
    setPreview(null);
    setPreviewError(null);
    setPreviewLoading(false);
    setModalError(null);
    setFeedback("");
    setComment("");
  }

  async function loadPreview(target: PlanKey) {
    setPreviewLoading(true);
    setPreviewError(null);
    setPreview(null);
    try {
      const data = await requestJson<PlanChangePreview & { error?: string }>(
        "/api/subscription/change-plan/preview",
        { method: "POST", body: { plan: target } },
      );
      setPreview(data);
    } catch (err) {
      setPreviewError(describeError(err));
    } finally {
      setPreviewLoading(false);
    }
  }

  function openChange(change: PlanChange) {
    setModalError(null);
    setModal({ kind: "change", change });
    if (change.kind === "upgrade") void loadPreview(change.target);
  }

  function confirmChange(change: PlanChange) {
    void runAction(`change:${change.target}`, () =>
      requestJson<ActionResponse>("/api/subscription/change-plan", {
        method: "POST",
        body: { plan: change.target },
      }),
    );
  }

  function confirmCancel() {
    void runAction("cancel", () =>
      requestJson<ActionResponse>("/api/subscription/cancel", {
        method: "POST",
        body: {
          ...(feedback ? { feedback } : {}),
          ...(comment.trim() ? { comment: comment.trim() } : {}),
        },
      }),
    );
  }

  function resume() {
    void runAction("resume", () =>
      requestJson<ActionResponse>("/api/subscription/resume", { method: "POST" }),
    );
  }

  function keepCurrentPlan() {
    void runAction("keep", () =>
      requestJson<ActionResponse>("/api/subscription/change-plan", { method: "DELETE" }),
    );
  }

  // The portal route resolves the billing customer from the signed-in user, so
  // the link never carries a customer id.
  const portalHref = "/api/customer-portal";
  // Without a provider customer the portal route can only bounce (tester F1): the section says who handles billing.
  const portal = billingPortalAvailable(subscription);
  const paymentIssue = view.status === "on_hold" || view.status === "past_due";

  // Loading: the store has not answered yet.
  if (subscription === null) {
    return (
      <section id="membership" ref={rootRef} className={chromeClass(chrome, { marketing: "scroll-mt-24", shell: "scroll-mt-4" })} data-testid="membership-section">
        <div className="border border-cb-border bg-cb-hover p-6 flex items-center gap-3">
          <Loader2 className="w-4 h-4 text-cb-text-muted animate-spin" />
          <p style={SANS} className="text-xs tracking-[0.2em] uppercase text-cb-text-muted">
            Loading membership
          </p>
        </div>
      </section>
    );
  }

  if (view.store && (view.entitled || paymentIssue)) {
    const store = storeBillingCopy(view.store);
    return (
      <section id="membership" ref={rootRef} className={chromeClass(chrome, { marketing: "scroll-mt-24", shell: "scroll-mt-4" })} data-testid="membership-section">
        <div data-testid="membership-in-store" className="border border-cb-border bg-cb-hover p-6 sm:p-8">
          <p style={SANS} className="text-[10px] tracking-[0.3em] uppercase text-cb-text-muted mb-4">
            Membership
          </p>
          <h2 style={SERIF} className="text-3xl sm:text-4xl text-cb-text mb-1">
            {paymentIssue ? <>Payment didn&apos;t go through</> : PLAN_NAME}
          </h2>
          <p style={SANS} className="text-sm text-cb-text-muted max-w-md">
            {paymentIssue ? `${store.paymentFailed} Update your payment method there.` : store.details}
          </p>
          <a href={store.href} target="_blank" rel="noopener noreferrer" style={SANS} className="mt-5 inline-flex items-center gap-2 text-sm font-medium text-cb-text underline underline-offset-3">
            {store.manage}
            <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.5} aria-hidden="true" />
          </a>
        </div>
      </section>
    );
  }

  if (!view.entitled) {
    if (paymentIssue && !portal) {
      return (
        <section id="membership" ref={rootRef} className={chromeClass(chrome, { marketing: "scroll-mt-24", shell: "scroll-mt-4" })} data-testid="membership-section">
          <div data-testid="membership-update-payment" className="block border border-cb-border-strong bg-cb-hover p-6 sm:p-8">
            <p style={SANS} className="text-[10px] tracking-[0.3em] uppercase text-cb-text-muted mb-4">
              Membership
            </p>
            <h2 style={SERIF} className="text-3xl sm:text-4xl text-cb-text mb-1">
              Payment didn&apos;t go through
            </h2>
            <p style={SANS} className="text-sm text-cb-text-muted max-w-md">
              Your last {PLAN_NAME} plan payment did not go through. {BILLING_BY_SUPPORT_LEAD}{" "}
              <a href={`mailto:${SUPPORT_EMAIL}`} className="text-cb-text underline underline-offset-3">
                {SUPPORT_EMAIL}
              </a>
            </p>
          </div>
        </section>
      );
    }
    if (paymentIssue) {
      // A failed renewal put the subscription on hold: the provider keeps retrying the
      // charge, so fixing the card revives this subscription. Starting a new
      // plan here would risk a second, parallel subscription.
      return (
        <section id="membership" ref={rootRef} className={chromeClass(chrome, { marketing: "scroll-mt-24", shell: "scroll-mt-4" })} data-testid="membership-section">
          <a
            href={portalHref}
            data-testid="membership-update-payment"
            className="group block border border-cb-border-strong bg-cb-hover hover:border-cb-text-muted transition-colors p-6 sm:p-8"
          >
            <p style={SANS} className="text-[10px] tracking-[0.3em] uppercase text-cb-text-muted mb-4">
              Membership
            </p>
            <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
              <div>
                <h2 style={SERIF} className="text-3xl sm:text-4xl text-cb-text mb-1">
                  Update payment method
                </h2>
                <p style={SANS} className="text-sm text-cb-text-muted max-w-md">
                  Your last {PLAN_NAME} plan payment did not go through. Update your card and
                  your access resumes as soon as the payment succeeds.
                </p>
              </div>
              <span
                style={SANS}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-cb-accent text-cb-accent-fg text-sm font-medium self-start sm:self-auto"
              >
                <CreditCard className="w-3.5 h-3.5" strokeWidth={1.5} />
                Update payment method
                <ArrowRight
                  className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform"
                  strokeWidth={1.5}
                />
              </span>
            </div>
          </a>
        </section>
      );
    }

    return (
      <section id="membership" ref={rootRef} className={chromeClass(chrome, { marketing: "scroll-mt-24", shell: "scroll-mt-4" })} data-testid="membership-section">
        <a
          href="/pricing"
          data-testid="membership-upsell"
          className="group block border border-cb-border bg-cb-hover hover:border-cb-border-strong transition-colors p-6 sm:p-8"
        >
          <p style={SANS} className="text-[10px] tracking-[0.3em] uppercase text-cb-text-muted mb-4">
            Membership
          </p>
          <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
            <div>
              <h2 style={SERIF} className="text-3xl sm:text-4xl text-cb-text mb-1">
                {PLAN_NAME} plan
              </h2>
              <p style={SANS} className="text-sm text-cb-text-muted">
                from{" "}
                <span style={SERIF} className="text-lg text-cb-text-secondary">
                  {YEARLY_PER_MONTH}
                </span>
                /month billed yearly, or {formatPrice(BILLING_PLANS.monthly.priceCents)}/mo
              </p>
            </div>
            <span
              style={SANS}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-cb-accent text-cb-accent-fg text-sm font-medium self-start sm:self-auto"
            >
              See plans
              <ArrowRight
                className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform"
                strokeWidth={1.5}
              />
            </span>
          </div>
        </a>
      </section>
    );
  }

  // The provider keeps a period-end cancellation `active` with cancelAtPeriodEnd set;
  // status `cancelled` without that flag means access ended immediately.
  const immediateCancel = view.status === "cancelled" && !view.cancelAtPeriodEnd;
  const terminal = immediateCancel || view.status === "expired" || view.status === "failed";
  const cancelling = !terminal && (view.cancelAtPeriodEnd || view.status === "cancelled");
  // The lifetime purchase (DESIGN "Lifetime"): paid once, nothing renews, nothing to switch or cancel.
  const lifetime = !terminal && view.planKey === "lifetime";
  const trialCopy = terminal || lifetime
    ? null
    : trialMembershipCopy({
        trial: view.trial,
        cancelAtPeriodEnd: view.cancelAtPeriodEnd,
        interval: view.interval,
        priceCents: view.priceCents,
      });
  // fix-r8 (A8): an active plan whose period end has passed (renewal not confirmed yet; access continues) never shows
  // that date as something still to come ("Cancels on", "Access continues until", "renewing on").
  const endPassed = periodEndPassed(view.periodEnd);
  const badge = lifetime
    ? { label: "Lifetime", tone: "active" as const }
    : trialCopy
    ? { label: trialCopy.badge, tone: "active" as const }
    : terminal
    ? { label: "Ended", tone: "warning" as const }
    : cancelling
      ? { label: endPassed ? "Cancelling" : `Cancels on ${formatMembershipDate(view.periodEnd)}`, tone: "warning" as const }
      : paymentIssue
        ? { label: "Payment issue", tone: "warning" as const }
        : { label: "Active", tone: "active" as const };
  const dateLabel = lifetime
    ? "Access"
    : trialCopy
    ? trialCopy.dateLabel
    : terminal
      ? "Access"
      : cancelling
        ? endPassed
          ? "Access"
          : "Access until"
        : renewalLabel(view.periodEnd);
  // fix-r9 item 5: an active plan whose renewal is not confirmed yet (its period end has passed): no stale date as a
  // field, one plain line under the card, and no "current period" wording in the cancel tile.
  const renewalUnconfirmed = !terminal && !lifetime && !trialCopy && !cancelling && endPassed;
  const priceLabel = lifetime
    ? describePlanPrice({ interval: null, priceCents: view.priceCents ?? LIFETIME_PRODUCT.priceCents })
    : view.priceCents !== null && view.interval
      ? describePlanPrice({ interval: view.interval, priceCents: view.priceCents })
      : null;
  const planDescriptor = lifetime
    ? "Paid once · yours for life"
    : view.interval === "year"
        ? "Billed yearly"
        : view.interval === "month"
          ? "Billed monthly"
          : null;
  const inTrial = !!view.trial?.active;
  // fix-r10 item 3 (staging e3085453: "Switch to yearly … Prorated today" while the renewal was unconfirmed): no plan
  // switch until the renewal lands. The upgrade would be billed against a period that has already ended (no credit,
  // the full yearly price, beside the pending renewal) and a switch "at renewal" would be dated in the past; the server
  // refuses both meanwhile (plan_change_renewal_unconfirmed).
  const changes = renewalUnconfirmed || lifetime ? [] : availablePlanChanges(view.planKey, { inTrial });
  const tiles: React.ReactNode[] = [];

  for (const change of changes) {
    const target = BILLING_PLANS[change.target];
    const scheduledForTarget = scheduledChange?.planKey === change.target;
    if (scheduledForTarget) {
      tiles.push(
        <ActionTile
          key={`scheduled:${change.target}`}
          icon={CalendarClock}
          title={`Switching to ${target.label.toLowerCase()} on ${formatMembershipDate(scheduledChange?.effectiveAt)}`}
          detail={`${describePlanPrice(target)} from your renewal date. Changed your mind? Keep ${view.planKey === "yearly" ? "yearly" : "your current plan"}.`}
          actionLabel={pending === "keep" ? "Working…" : "Keep current plan"}
          onClick={keepCurrentPlan}
          disabled={busy}
          testId="keep-current-plan"
        />,
      );
      continue;
    }
    if (inTrial) {
      tiles.push(
        <ActionTile
          key={`change:${change.target}`}
          icon={ArrowUpRight}
          title={`Switch to ${target.label.toLowerCase()}`}
          detail={`${describePlanPrice(target)} from ${formatMembershipDate(view.trial?.endsAt ?? view.periodEnd)}, when your trial ends. Nothing is charged today.`}
          onClick={() => openChange(change)}
          disabled={busy}
          highlight={change.target === "yearly"}
          testId={`switch-to-${change.target}`}
        />,
      );
      continue;
    }
    if (change.kind === "upgrade") {
      const detail =
        change.target === "yearly"
          ? `${describePlanPrice(target)}, ${YEARLY_PER_MONTH}/month. Save ${SAVINGS.percent}%. Prorated today.`
          : `${describePlanPrice(target)} instead of ${priceLabel ?? "your current price"}. Applies today.`;
      tiles.push(
        <ActionTile
          key={`change:${change.target}`}
          icon={ArrowUpRight}
          title={`Switch to ${target.label.toLowerCase()}`}
          detail={detail}
          onClick={() => openChange(change)}
          disabled={busy}
          highlight
          testId={`switch-to-${change.target}`}
        />,
      );
    } else {
      tiles.push(
        <ActionTile
          key={`change:${change.target}`}
          icon={CalendarClock}
          title={`Switch to ${target.label.toLowerCase()} at renewal`}
          detail={`${describePlanPrice(target)} starting ${formatMembershipDate(view.periodEnd)}. Nothing changes until then.`}
          onClick={() => openChange(change)}
          disabled={busy}
          testId={`switch-to-${change.target}`}
        />,
      );
    }
  }

  if (view.cancelAtPeriodEnd && !terminal) {
    tiles.push(
      <ActionTile
        key="resume"
        icon={RotateCcw}
        title={pending === "resume" ? "Resuming…" : "Resume subscription"}
        detail={
          inTrial
            ? `Keep coaching after your trial. First charge ${priceLabel ?? ""} on ${formatMembershipDate(view.trial?.endsAt ?? view.periodEnd)}.`.replace("  ", " ")
            : endPassed
              ? "Keep your plan renewing."
              : `Keep your plan renewing on ${formatMembershipDate(view.periodEnd)}.`
        }
        onClick={resume}
        disabled={busy}
        highlight
        testId="resume-subscription"
      />,
    );
  }
  // A monthly or yearly subscriber may buy lifetime (the subscription ends then; unused days of the last payment are
  // refunded, DESIGN "Lifetime"). Same checkout as the pricing page, plan `lifetime`.
  if (!lifetime && !terminal && !cancelling && !paymentIssue && (view.planKey === "monthly" || view.planKey === "yearly")) {
    tiles.push(
      <ActionTile
        key="lifetime"
        icon={ArrowUpRight}
        title={lifetimeCheckout.isPending || lifetimeCheckout.isSuccess ? CTA_PENDING_LABEL : LIFETIME_COPY.cta}
        detail={`${LIFETIME_COPY.pitch} ${LIFETIME_COPY.switchNote}`}
        onClick={() => lifetimeCheckout.mutate({ plan: "lifetime", source: "pricing", returnPath: window.location.pathname }, { onError: () => toast.error("Could not start checkout. Try again.") })}
        disabled={busy || lifetimeCheckout.isPending}
        testId="get-lifetime"
      />,
    );
  }
  // A lifetime member has nothing to cancel.
  if (!lifetime && !view.cancelAtPeriodEnd && !cancelling && !terminal) {
    tiles.push(
      <ActionTile
        key="cancel"
        icon={Ban}
        title={inTrial ? "Cancel trial" : endPassed ? "Cancel membership" : "Cancel at period end"}
        detail={
          inTrial
            ? `You won't be charged. Access continues until ${formatMembershipDate(view.trial?.endsAt ?? view.periodEnd)}.`
            : endPassed
              ? "Your membership won't renew. Nothing more is charged."
              : `Access continues until ${formatMembershipDate(view.periodEnd)}. Resume anytime before then.`
        }
        onClick={() => {
          setModalError(null);
          setModal({ kind: "cancel" });
        }}
        disabled={busy}
        testId="cancel-subscription"
      />,
    );
  }

  tiles.push(
    portal ? (
      <LinkTile
        key="portal"
        icon={CreditCard}
        title="Manage billing"
        detail={lifetime ? "Your receipt and billing details." : "Payment method, invoices and receipts."}
        href={portalHref}
        external
        testId="manage-billing"
      />
    ) : (
      <LinkTile key="portal" icon={CreditCard} title="Billing" detail={BILLING_BY_SUPPORT} href={`mailto:${SUPPORT_EMAIL}`} testId="billing-by-support" />
    ),
    <LinkTile
      key="support"
      icon={LifeBuoy}
      title="Get support"
      detail={SUPPORT_EMAIL}
      href={`mailto:${SUPPORT_EMAIL}`}
      testId="get-support"
    />,
  );

  const activeChange = modal?.kind === "change" ? modal.change : null;
  const changeTarget = activeChange ? BILLING_PLANS[activeChange.target] : null;

  return (
    <section id="membership" ref={rootRef} className={chromeClass(chrome, { marketing: "scroll-mt-24", shell: "scroll-mt-4" })} data-testid="membership-section">
      {/* Status card */}
      <div className="border border-cb-border bg-cb-hover">
        <div className="p-6 sm:p-8">
          <div className="flex items-center justify-between gap-4 mb-6">
            <p style={SANS} className="text-[10px] tracking-[0.3em] uppercase text-cb-text-muted">
              Membership
            </p>
            <span className="flex items-center gap-2.5">
              <span className="relative flex h-2 w-2">
                {badge.tone === "active" && (
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                )}
                <span
                  className={cn(
                    "relative inline-flex rounded-full h-2 w-2",
                    badge.tone === "active" ? "bg-amber-500" : "bg-cb-text-muted",
                  )}
                />
              </span>
              <span
                style={SANS}
                data-testid="membership-badge"
                className={cn(
                  "text-[11px] font-medium uppercase tracking-widest",
                  badge.tone === "active" ? "text-amber-400" : "text-cb-text-secondary",
                )}
              >
                {badge.label}
              </span>
            </span>
          </div>
          <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
            <div>
              <h2 style={SERIF} className="text-3xl sm:text-4xl text-cb-text mb-1">
                {PLAN_NAME}
              </h2>
              {planDescriptor && (
                <p style={SANS} className="text-xs text-cb-text-muted">
                  {planDescriptor}
                </p>
              )}
            </div>
            {priceLabel && (
              <p
                style={SERIF}
                className="text-2xl sm:text-3xl text-cb-text-secondary"
                data-testid="membership-price"
              >
                {priceLabel}
              </p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-px bg-cb-hover border-t border-cb-border">
          <div className="bg-cb-bg p-5">
            <p style={SANS} className="text-[10px] tracking-[0.3em] uppercase text-cb-text-muted mb-2">
              {dateLabel}
            </p>
            <p style={MONO} className="text-sm text-cb-text-secondary" data-testid="membership-period-end">
              {lifetime
                ? "For life"
                : terminal
                ? "Ended"
                : trialCopy
                  ? trialCopy.dateValue
                  : endPassed
                    ? cancelling
                      ? "Ending now"
                      : RENEWAL_BEING_CONFIRMED
                    : formatMembershipDate(view.periodEnd)}
            </p>
          </div>
          <div className="bg-cb-bg p-5">
            <p style={SANS} className="text-[10px] tracking-[0.3em] uppercase text-cb-text-muted mb-2">
              Status
            </p>
            <p
              style={MONO}
              className={cn("text-sm", badge.tone === "active" ? "text-amber-400" : "text-cb-text-secondary")}
              data-testid="membership-status"
            >
              {humanizeStatus(view.status)}
            </p>
          </div>
        </div>
        {renewalUnconfirmed ? (
          <p style={SANS} className="border-t border-cb-border bg-cb-bg p-5 text-sm text-cb-text-secondary" data-testid="membership-renewal-note">
            {RENEWAL_UNCONFIRMED}
          </p>
        ) : null}
      </div>

      {paymentIssue && (
        <div className="mt-4 border border-cb-border-strong bg-cb-hover p-4">
          <p style={SANS} className="text-sm text-cb-text-secondary">
            {portal
              ? "Your last payment did not go through. Update your payment method under Manage billing to keep your access."
              : `Your last payment did not go through. ${BILLING_BY_SUPPORT}`}
          </p>
        </div>
      )}

      {/* Actions */}
      <div className="mt-4 border border-cb-border">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-px bg-cb-hover">{tiles}</div>
      </div>

      {/* Plan change modal */}
      <MembershipModal
        isOpen={activeChange !== null}
        onClose={closeModal}
        locked={busy}
        testId="change-plan-modal"
        title={
          activeChange?.kind === "downgrade"
            ? `Switch to ${changeTarget?.label.toLowerCase()} at renewal`
            : `Switch to ${changeTarget?.label.toLowerCase()}`
        }
        description={
          activeChange?.kind === "downgrade"
            ? `Your ${PLAN_NAME} plan stays as it is until ${formatMembershipDate(view.periodEnd)}. From then on you are billed ${changeTarget ? describePlanPrice(changeTarget) : ""}.`
            : "The unused part of your current period is credited against the new plan, so you only pay the difference today."
        }
      >
        {activeChange && changeTarget && (
          <div className="space-y-5">
            {activeChange.kind === "upgrade" ? (
              <div className="border border-cb-border">
                <div className="grid grid-cols-2 gap-px bg-cb-hover">
                  <div className="bg-cb-bg p-4">
                    <p style={SANS} className="text-[10px] tracking-[0.3em] uppercase text-cb-text-muted mb-2">
                      Charged today
                    </p>
                    {previewLoading ? (
                      <Loader2 className="w-4 h-4 text-cb-text-muted animate-spin" />
                    ) : (
                      <p style={SERIF} className="text-2xl text-cb-text" data-testid="preview-charge">
                        {preview && preview.immediateChargeCents !== null
                          ? formatMinorUnits(preview.immediateChargeCents, preview.currency)
                          : "—"}
                      </p>
                    )}
                  </div>
                  <div className="bg-cb-bg p-4">
                    <p style={SANS} className="text-[10px] tracking-[0.3em] uppercase text-cb-text-muted mb-2">
                      Then
                    </p>
                    <p style={SERIF} className="text-2xl text-cb-text">
                      {describePlanPrice(changeTarget)}
                    </p>
                  </div>
                </div>
                <div className="border-t border-cb-border bg-cb-bg p-4">
                  <p style={SANS} className="text-xs text-cb-text-muted">
                    {previewLoading
                      ? "Working out your prorated amount…"
                      : preview
                        ? `Next renewal ${formatMembershipDate(preview.newPlan.nextBillingDate)}${describeCreditMovement(preview)}.`
                        : previewError
                          ? previewError
                          : "Preview unavailable."}
                  </p>
                  {previewError && !previewLoading && (
                    <button
                      type="button"
                      onClick={() => void loadPreview(activeChange.target)}
                      style={SANS}
                      className="mt-2 text-xs uppercase tracking-widest text-cb-text-secondary hover:text-cb-text transition-colors"
                    >
                      Retry preview
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="border border-cb-border bg-cb-bg p-4 grid grid-cols-2 gap-4">
                <div>
                  <p style={SANS} className="text-[10px] tracking-[0.3em] uppercase text-cb-text-muted mb-2">
                    Takes effect
                  </p>
                  <p style={MONO} className="text-sm text-cb-text-secondary">
                    {formatMembershipDate(view.periodEnd)}
                  </p>
                </div>
                <div>
                  <p style={SANS} className="text-[10px] tracking-[0.3em] uppercase text-cb-text-muted mb-2">
                    New price
                  </p>
                  <p style={MONO} className="text-sm text-cb-text-secondary">
                    {describePlanPrice(changeTarget)}
                  </p>
                </div>
              </div>
            )}

            {modalError && <ModalError message={modalError} />}

            <div className="flex flex-col sm:flex-row gap-3">
              <PrimaryButton
                onClick={() => confirmChange(activeChange)}
                disabled={busy || (activeChange.kind === "upgrade" && !preview)}
                loading={pending === `change:${activeChange.target}`}
                testId="confirm-change-plan"
              >
                {activeChange.kind === "downgrade"
                  ? `Switch on ${formatMembershipDate(view.periodEnd)}`
                  : preview && preview.immediateChargeCents !== null
                    ? `Pay ${formatMinorUnits(preview.immediateChargeCents, preview.currency)} and switch`
                    : "Confirm switch"}
              </PrimaryButton>
              <SecondaryButton onClick={closeModal} disabled={busy}>
                Keep current plan
              </SecondaryButton>
            </div>
          </div>
        )}
      </MembershipModal>

      {/* Cancel modal */}
      <MembershipModal
        isOpen={modal?.kind === "cancel"}
        onClose={closeModal}
        locked={busy}
        testId="cancel-modal"
        title={inTrial ? "Cancel your free trial" : endPassed ? "Cancel membership" : "Cancel at period end"}
        description={
          inTrial
            ? `Your trial continues until ${formatMembershipDate(view.trial?.endsAt ?? view.periodEnd)} and your card will not be charged. You can resume anytime before then.`
            : endPassed
              ? "Your membership won't renew and you won't be billed again."
              : `You keep full access until ${formatMembershipDate(view.periodEnd)} and will not be billed again. You can resume anytime before then.`
        }
      >
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            confirmCancel();
          }}
        >
          <div>
            <label
              htmlFor="cancel-feedback"
              style={SANS}
              className="block text-xs text-cb-text-muted uppercase tracking-widest mb-3"
            >
              Reason (optional)
            </label>
            <select
              id="cancel-feedback"
              value={feedback}
              onChange={(event) => setFeedback(event.target.value as CancellationFeedbackValue | "")}
              disabled={busy}
              style={SANS}
              className="w-full px-4 py-3 bg-transparent border border-cb-border text-cb-text focus:outline-none focus:border-cb-border-strong transition-colors duration-300"
              data-testid="cancel-feedback"
            >
              <option value="">Prefer not to say</option>
              {CANCELLATION_FEEDBACK_VALUES.map((value) => (
                <option key={value} value={value}>
                  {CANCELLATION_FEEDBACK_LABELS[value]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              htmlFor="cancel-comment"
              style={SANS}
              className="block text-xs text-cb-text-muted uppercase tracking-widest mb-3"
            >
              Anything we should know? (optional)
            </label>
            <textarea
              id="cancel-comment"
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              maxLength={1000}
              rows={3}
              disabled={busy}
              placeholder="What would have made you stay?"
              style={SANS}
              className="w-full px-4 py-3 bg-transparent border border-cb-border text-cb-text placeholder-cb-text-faint focus:outline-none focus:border-cb-border-strong transition-colors duration-300 resize-none"
              data-testid="cancel-comment"
            />
          </div>

          {modalError && <ModalError message={modalError} />}

          <div className="flex flex-col sm:flex-row gap-3">
            <PrimaryButton type="submit" disabled={busy} loading={pending === "cancel"} testId="confirm-cancel">
              Cancel on {formatMembershipDate(view.periodEnd)}
            </PrimaryButton>
            <SecondaryButton onClick={closeModal} disabled={busy}>
              Keep my plan
            </SecondaryButton>
          </div>
        </form>
      </MembershipModal>
    </section>
  );
}

/**
 * A provider preview reports `customer_credits` as a signed net movement: negative when
 * existing credit was consumed to offset the charge (the usual upgrade case),
 * positive when the change added credit to the balance.
 */
function describeCreditMovement(preview: PlanChangePreview): string {
  const credits = preview.customerCreditsCents ?? 0;
  if (credits < 0) {
    return `, after ${formatMinorUnits(-credits, preview.currency)} in credit applied`;
  }
  if (credits > 0) {
    return `, with ${formatMinorUnits(credits, preview.currency)} added to your credit balance`;
  }
  return "";
}

function humanizeStatus(status: string | null): string {
  if (!status) return "Active";
  return status
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

type IconType = React.ComponentType<{ className?: string; strokeWidth?: number }>;

function ActionTile({
  icon: Icon,
  title,
  detail,
  onClick,
  disabled,
  highlight,
  actionLabel,
  testId,
}: {
  icon: IconType;
  title: string;
  detail: string;
  onClick: () => void;
  disabled?: boolean;
  highlight?: boolean;
  /** Renders a secondary button inside the tile instead of making the whole tile the button. */
  actionLabel?: string;
  testId?: string;
}) {
  if (actionLabel) {
    return (
      <div className="bg-cb-bg p-5 flex flex-col" data-testid={testId ? `${testId}-tile` : undefined}>
        <div className="flex items-center justify-between mb-3">
          <Icon className="w-5 h-5 text-amber-400" strokeWidth={1.5} />
        </div>
        <p style={SANS} className="text-sm font-medium text-cb-text mb-1">
          {title}
        </p>
        <p style={SANS} className="text-xs text-cb-text-muted mb-4">
          {detail}
        </p>
        <button
          type="button"
          onClick={onClick}
          disabled={disabled}
          style={SANS}
          data-testid={testId}
          className="mt-auto self-start px-4 py-2 text-xs font-medium uppercase tracking-widest border border-cb-border-strong text-cb-text-secondary hover:text-cb-text hover:bg-cb-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {actionLabel}
        </button>
      </div>
    );
  }
  return (
    <motion.button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      whileTap={disabled ? undefined : { scale: 0.995 }}
      transition={{ duration: 0.2, ease: EASE }}
      className="group bg-cb-bg hover:bg-cb-hover transition-colors p-5 flex flex-col text-left disabled:opacity-50 disabled:cursor-not-allowed"
    >
      <div className="flex items-center justify-between mb-3 w-full">
        <Icon className={cn("w-5 h-5", highlight ? "text-amber-400" : "text-cb-text-muted")} strokeWidth={1.5} />
        <ArrowRight
          className="w-4 h-4 text-cb-text-faint group-hover:text-cb-text-muted group-hover:translate-x-0.5 transition-all"
          strokeWidth={1.5}
        />
      </div>
      <p style={SANS} className="text-sm font-medium text-cb-text mb-1">
        {title}
      </p>
      <p style={SANS} className="text-xs text-cb-text-muted">
        {detail}
      </p>
    </motion.button>
  );
}

function LinkTile({
  icon: Icon,
  title,
  detail,
  href,
  external,
  testId,
}: {
  icon: IconType;
  title: string;
  detail: string;
  href: string;
  external?: boolean;
  testId?: string;
}) {
  return (
    <a
      href={href}
      target={external ? "_blank" : undefined}
      rel={external ? "noopener noreferrer" : undefined}
      data-testid={testId}
      className="group bg-cb-bg hover:bg-cb-hover transition-colors p-5 flex flex-col"
    >
      <div className="flex items-center justify-between mb-3">
        <Icon className="w-5 h-5 text-cb-text-muted" strokeWidth={1.5} />
        {external ? (
          <ArrowUpRight
            className="w-4 h-4 text-cb-text-faint group-hover:text-cb-text-muted transition-colors"
            strokeWidth={1.5}
          />
        ) : (
          <ArrowRight
            className="w-4 h-4 text-cb-text-faint group-hover:text-cb-text-muted group-hover:translate-x-0.5 transition-all"
            strokeWidth={1.5}
          />
        )}
      </div>
      <p style={SANS} className="text-sm font-medium text-cb-text mb-1">
        {title}
      </p>
      <p style={SANS} className="text-xs text-cb-text-muted">
        {detail}
      </p>
    </a>
  );
}

function PrimaryButton({
  children,
  onClick,
  disabled,
  loading,
  type = "button",
  testId,
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  loading?: boolean;
  type?: "button" | "submit";
  testId?: string;
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      style={SANS}
      className={cn(
        "group relative flex-1 flex items-center justify-center gap-2 px-6 py-3.5",
        "bg-cb-accent text-cb-accent-fg transition-all duration-300 overflow-hidden",
        "disabled:opacity-50 disabled:cursor-not-allowed",
      )}
    >
      <span className="absolute inset-0 bg-cb-bg origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-300" />
      <span className="relative z-10 text-sm font-medium group-hover:text-cb-text transition-colors duration-300 flex items-center gap-2">
        {loading && <Loader2 className="w-4 h-4 animate-spin" />}
        {children}
      </span>
    </button>
  );
}

function SecondaryButton({
  children,
  onClick,
  disabled,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      style={SANS}
      className="px-6 py-3.5 border border-cb-border-strong text-sm text-cb-text-secondary hover:text-cb-text hover:bg-cb-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {children}
    </button>
  );
}

function ModalError({ message }: { message: string }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className="border border-cb-border-strong p-3"
      role="alert"
    >
      <p style={SANS} className="text-cb-text-secondary text-sm">
        {message}
      </p>
    </motion.div>
  );
}
