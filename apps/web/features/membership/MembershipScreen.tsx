"use client";

// Settings › Membership (phase-10 plan §4.15-4.17, §5.2 "Membership page and modals", §5.5). The plan card paints from
// the server's view (RSC, 0 extra statements, `x-rc-now` aware in non-prod) seeded into `qk.billing.membership()`; the
// billing card loads `GET /api/billing/details` on its own skeleton so the provider's latency never blocks the page.
// Modals live in the URL (`?modal=switch-plan&to=…`, `?modal=cancel&step=…`) through the History API (no RSC round
// trip) and load with next/dynamic on intent. Returns from the provider: `?payment=updated` → one
// `POST /api/billing/refresh`, then `entitlement:changed` or the 2/4/8 s fallback poll (30 s cap) until the state is
// no longer past_due; `?modal=switch-plan&step=done` → the done step with the same poll. Realtime:
// `entitlement:changed` invalidates the view (BIL-3 answers 304 when unchanged) and, for `payment_*`, the details.
import { markLeaving } from "@/lib/analytics/posthog-client";
import "./membership.css";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MembershipView } from "@repo/contracts/http/billing";
import { MEMBERSHIP_PATH, MEMBERSHIP_RETURN_POLL_MS, MEMBERSHIP_RETURN_POLL_STOP_MS } from "@repo/contracts/http/billing.plain";
import { notify } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/errors";
import { useStartCheckout } from "@/lib/api/mutations/billing";
import { qk } from "@/lib/api/keys";
import { cancelFlowEntry } from "@/lib/billing/membership-view";
import { fallbackInterval, type FallbackSchedule } from "@/lib/realtime/fallback-interval";
import { useMembershipEvents } from "@/lib/realtime/handlers/membership";
import { trackSettings } from "@/features/settings/telemetry";
import { MembershipBody, type DetailsState } from "./MembershipBody";
import { PAGE, actionEventName, actionToast, cardLine, type DateCtx, type PlanAction } from "./copy";
import {
  adoptMembership,
  cancelPlanChange,
  detailsQuery,
  membershipQuery,
  newIdempotencyKey,
  paymentMethodLink,
  previewQuery,
  refreshMembership,
  resumeMembership,
  type SwitchTarget,
} from "./data";
import { openPortal } from "./openPortal";

const PlanSwitchDialog = dynamic(() => import("./PlanSwitchDialog"), { ssr: false });
const CancelFlowDialog = dynamic(() => import("./CancelFlowDialog"), { ssr: false });

const RETURN_POLL: FallbackSchedule = { delayMs: MEMBERSHIP_RETURN_POLL_MS[0], stepsMs: MEMBERSHIP_RETURN_POLL_MS.slice(1), stopAfterMs: MEMBERSHIP_RETURN_POLL_STOP_MS };

type Modal = { kind: "switch"; to: SwitchTarget; returned: boolean } | { kind: "cancel"; step: "offer" | "reason" | null } | null;

function readModal(search: URLSearchParams, view: MembershipView | undefined): Modal {
  const modal = search.get("modal");
  if (modal === "switch-plan") {
    const to = search.get("to");
    const target: SwitchTarget = to === "monthly" || to === "yearly" ? to : (view?.actions.switchTo[0] ?? "yearly");
    return { kind: "switch", to: target, returned: search.get("step") === "done" };
  }
  if (modal === "cancel") {
    const step = search.get("step");
    return { kind: "cancel", step: step === "offer" || step === "reason" ? step : null };
  }
  return null;
}

function setSearch(mutate: (p: URLSearchParams) => void, mode: "push" | "replace" = "push"): void {
  const url = new URL(window.location.href);
  mutate(url.searchParams);
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (mode === "push") window.history.pushState(null, "", next);
  else window.history.replaceState(null, "", next);
}

function useSearch(): URLSearchParams {
  // Read after hydration (the server render has no modal), then kept in step with history changes.
  const [search, setSearchState] = useState(() => new URLSearchParams(""));
  useEffect(() => {
    const sync = () => setSearchState(new URLSearchParams(window.location.search));
    sync();
    window.addEventListener("popstate", sync);
    // Our own push/replace fire no popstate: the setters below dispatch this event themselves.
    window.addEventListener("rc:membership-url", sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("rc:membership-url", sync);
    };
  }, []);
  return search;
}

function navigate(mutate: (p: URLSearchParams) => void, mode: "push" | "replace" = "push"): void {
  setSearch(mutate, mode);
  window.dispatchEvent(new Event("rc:membership-url"));
}

export function MembershipScreen({
  initial,
  timeZone,
  locale,
  savedMistakes = null,
}: {
  initial: MembershipView;
  timeZone: string;
  locale?: string;
  /** The member's Mistake Bank size for the cancel offer ("41 saved mistakes stay"); null: unknown (FIX-1, m14). */
  savedMistakes?: number | null;
}) {
  const qc = useQueryClient();
  const search = useSearch();
  const paymentReturn = search.get("payment") === "updated";
  const switchReturn = search.get("modal") === "switch-plan" && search.get("step") === "done";
  const [polling, setPolling] = useState(false);
  if ((paymentReturn || switchReturn) && !polling) setPolling(true);
  const pollStartState = useRef(initial.state);

  const membership = useQuery({
    ...membershipQuery(initial),
    refetchInterval: (query) => {
      const data = query.state.data as MembershipView | undefined;
      const done = !data ? false : paymentReturn ? data.state !== "past_due" : switchReturn ? data.state !== pollStartState.current || !!data.scheduledChange : true;
      return fallbackInterval(query, RETURN_POLL, polling && !done, Date.now());
    },
  });
  const view = membership.data;
  const details = useQuery({ ...detailsQuery(), enabled: !!view && view.state !== "free" });
  const ctx: DateCtx = { timeZone, locale };
  const [busy, setBusy] = useState<PlanAction["key"] | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  useMembershipEvents(true);

  // One view event per page view.
  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current || !view) return;
    viewed.current = true;
    trackSettings("membership_viewed", { state: view.state });
  }, [view]);

  // `?payment=updated` (the provider's card page sent the member back): one refresh, then realtime or the poll.
  const refreshed = useRef(false);
  useEffect(() => {
    if (!paymentReturn || refreshed.current) return;
    refreshed.current = true;
    notify.success(PAGE.paymentReturn);
    void refreshMembership()
      .then((r) => adoptMembership(qc, r.membership))
      .catch(() => undefined)
      .finally(() => {
        setPolling(true);
        navigate((p) => p.delete("payment"), "replace");
      });
  }, [paymentReturn, qc]);

  const modal = readModal(search, view);
  // The cancel dialog keeps the view it opened with: its own answer (cancelling, paused) closes the offer otherwise.
  const [cancelView, setCancelView] = useState<MembershipView | null>(null);
  if (modal?.kind === "cancel" && view && !cancelView && cancelFlowEntry(view)) setCancelView(view);
  if (modal?.kind !== "cancel" && cancelView) setCancelView(null);
  // The switch dialog too (regression: switch-downgrade-done-step): a yearly → monthly switch answers `switching`,
  // whose actions offer no switch, and the dialog unmounted before its done step showed.
  const [switchView, setSwitchView] = useState<MembershipView | null>(null);
  if (modal?.kind === "switch" && view && !switchView && view.actions.switchTo.length > 0) setSwitchView(view);
  if (modal?.kind !== "switch" && switchView) setSwitchView(null);

  const fail = (err: unknown) => {
    if (err instanceof ApiError && err.code === "upstream_unavailable" && err.details?.kind === "refresh") {
      const stored = err.details.membership as MembershipView | undefined;
      if (stored) qc.setQueryData(qk.billing.membership(), stored);
      setRefreshFailed(true);
      return;
    }
    if (err instanceof ApiError && err.code === "not_configured") {
      notify.error(PAGE.notConfigured);
      return;
    }
    notify.error(err instanceof ApiError ? err.message : "Request failed. Nothing changed.");
  };

  const resume = useMutation({
    mutationFn: (what: "cancellation" | "pause") => resumeMembership(what),
    meta: { errorUi: "inline", paywall: "inline" },
  });
  const keepYearly = useMutation({ mutationFn: () => cancelPlanChange(), meta: { errorUi: "inline", paywall: "inline" } });
  const payment = useMutation({ mutationFn: () => paymentMethodLink(newIdempotencyKey()), meta: { errorUi: "inline", paywall: "inline" } });
  // "Get lifetime · $200" on a subscriber's card: the same checkout as the pricing page (POST /api/checkout, plan
  // `lifetime`); the browser leaves for the provider's page and the activation returns here.
  const lifetime = useStartCheckout();

  const run = async (key: PlanAction["key"], fn: () => Promise<{ membership: MembershipView }>, toastKey?: "resume" | "keep_yearly" | "cancel_pause" | "resume_now") => {
    setBusy(key);
    try {
      const out = await fn();
      adoptMembership(qc, out.membership);
      setRefreshFailed(false);
      if (toastKey) notify.success(actionToast(toastKey, out.membership, ctx));
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  const onAction = (action: PlanAction) => {
    if (!view) return;
    const event = actionEventName(action.key);
    if (event) trackSettings("membership_action_clicked", { action: event, state: view.state });
    switch (action.key) {
      case "get_lifetime":
        setBusy("get_lifetime");
        lifetime.mutate(
          { plan: "lifetime", source: "pricing", returnPath: MEMBERSHIP_PATH },
          {
            onError: (err) => {
              setBusy(null);
              fail(err);
            },
          },
        );
        return;
      case "switch_plan": {
        const to = action.to ?? view.actions.switchTo[0] ?? "yearly";
        trackSettings("plan_switch_opened", { from: view.plan.key ?? "monthly", to, trial: view.trial.active });
        navigate((p) => {
          p.set("modal", "switch-plan");
          p.set("to", to);
          p.delete("step");
        });
        return;
      }
      case "cancel": {
        const entry = cancelFlowEntry(view);
        trackSettings("cancel_flow_opened", { trial: view.trial.active, interval: view.plan.interval, offers: entry?.offerShown ?? "none" });
        navigate((p) => {
          p.set("modal", "cancel");
          p.set("step", entry?.step === "reason" ? "reason" : "offer");
        });
        return;
      }
      case "manage":
      case "history":
        trackSettings("billing_portal_opened", {});
        void openPortal().then((r) => {
          if (r === "failed") notify.error(PAGE.portalFailed);
        });
        return;
      case "resume":
        void run("resume", () => resume.mutateAsync("cancellation"), "resume");
        return;
      case "cancel_pause":
        void run("cancel_pause", () => resume.mutateAsync("pause"), "cancel_pause");
        return;
      case "resume_now":
        void run("resume_now", () => resume.mutateAsync("pause"), "resume_now");
        return;
      case "keep_yearly":
        void run("keep_yearly", () => keepYearly.mutateAsync(), "keep_yearly");
        return;
      case "update_payment":
        trackSettings("payment_update_clicked", {});
        setBusy("update_payment");
        void payment
          .mutateAsync()
          .then((r) => {
            markLeaving(); // fix-r29: payment_update_clicked leaves before the page does
            window.location.assign(r.paymentLink);
          })
          .catch((err: unknown) => {
            setBusy(null);
            fail(err);
          });
        return;
      default:
        return; // links (renew, start trial, support, see what's included) navigate by themselves
    }
  };

  const closeModal = () =>
    navigate((p) => {
      p.delete("modal");
      p.delete("to");
      p.delete("step");
    });

  const detailsState: DetailsState = details.isPending ? { status: "loading" } : details.isError ? { status: "error" } : { status: "ready", data: details.data };
  const state = membership.isError && !view ? "error" : !view ? "loading" : null;

  return (
    <>
      <MembershipBody
        view={view ?? null}
        state={state}
        details={detailsState}
        ctx={ctx}
        busy={busy}
        refreshFailed={refreshFailed}
        onAction={onAction}
        onSwitchIntent={(to) => void qc.prefetchQuery(previewQuery(to))}
        onRetry={() => void membership.refetch()}
        onReload={() => {
          setRefreshFailed(false);
          void refreshMembership()
            .then((r) => adoptMembership(qc, r.membership))
            .catch(fail);
        }}
      />
      {modal?.kind === "switch" && switchView ? (
        <PlanSwitchDialog
          open
          onOpenChange={(o) => {
            if (!o) closeModal();
          }}
          view={switchView}
          to={modal.to}
          ctx={ctx}
          returned={modal.returned}
          card={details.data?.card ? cardLine(details.data.card) : null}
          onUpdatePayment={() => {
            closeModal();
            onAction({ key: "update_payment", label: "", tone: "primary" });
          }}
        />
      ) : null}
      {modal?.kind === "cancel" && cancelView ? (
        <CancelFlowDialog
          open
          onOpenChange={(o) => {
            if (!o) closeModal();
          }}
          view={cancelView}
          ctx={ctx}
          step={modal.step}
          onStepChange={(step) => navigate((p) => p.set("step", step))}
          onSwitchYearly={() =>
            navigate((p) => {
              p.set("modal", "switch-plan");
              p.set("to", "yearly");
              p.delete("step");
            })
          }
          mistakes={savedMistakes}
        />
      ) : null}
    </>
  );
}
