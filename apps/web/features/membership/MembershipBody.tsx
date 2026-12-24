// The Membership page body (phase-10 plan §4.15; boards V4Membership, …Trial, …Cancelling, …PastDue, …Free and the
// phone / iPad membership boards): the plan card (name, line, sub, pill, actions, trial strip, past-due banner), the
// included list and the billing card (card on file + invoices, its own skeleton). Presentational: the data and the
// handlers come from MembershipScreen (real queries) or the dev demo (fixtures), so both render the same markup.
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import type { BillingDetails, MembershipView } from "@repo/contracts/http/billing";
import { Banner } from "@/components/ui/banner";
import { trackSettings } from "@/features/settings/telemetry";
import { Button, buttonVariants } from "@/components/ui/button";
import { membershipPill } from "@/lib/billing/membership-view";
import { TRIAL_ROW_ID } from "@/lib/billing/billing-details";
import {
  INCLUDED_ITEMS,
  INVOICE_STATUS_LABEL,
  PAGE,
  cardLine,
  includedList,
  invoiceAmount,
  lifetimeOfferNote,
  pastDueBanner,
  planActions,
  planCardCopy,
  shortDate,
  storeCopyOf,
  trialStrip,
  type DateCtx,
  type PlanAction,
} from "./copy";
import type { StoreBillingCopy } from "@/lib/billing/stores/copy";

export type DetailsState = { status: "loading" } | { status: "ready"; data: BillingDetails } | { status: "error" };

export type MembershipBodyProps = {
  /** null with `state` loading / error. */
  view: MembershipView | null;
  state?: "loading" | "error" | null;
  details: DetailsState;
  ctx: DateCtx;
  /** The action whose request is running (its button spins). */
  busy?: PlanAction["key"] | null;
  /** "Your change was saved but we couldn't refresh it yet." */
  refreshFailed?: boolean;
  onAction: (action: PlanAction) => void;
  /** Pointer/focus intent on the switch button (prefetch the preview, §5.2). */
  onSwitchIntent?: (to: "monthly" | "yearly") => void;
  onRetry: () => void;
  onReload?: () => void;
};

const TONE: Record<PlanAction["tone"], "primary" | "secondary" | "text"> = { primary: "primary", secondary: "secondary", text: "text" };

function ActionButton({ action, busy, onAction, onSwitchIntent }: { action: PlanAction; busy: boolean; onAction: (a: PlanAction) => void; onSwitchIntent?: (to: "monthly" | "yearly") => void }) {
  const cls = buttonVariants({ variant: TONE[action.tone], size: "lg" });
  if (action.href && action.external) {
    return (
      <a href={action.href} target="_blank" rel="noopener noreferrer" className={cls} data-testid={`mb-action-${action.key}`} onClick={() => onAction(action)}>
        {action.label} <ArrowUpRight aria-hidden="true" />
      </a>
    );
  }
  if (action.href) {
    return (
      <Link href={action.href} prefetch={false} className={cls} data-testid={`mb-action-${action.key}`} onClick={() => onAction(action)}>
        {action.label}
      </Link>
    );
  }
  const intent = action.key === "switch_plan" && action.to && onSwitchIntent ? () => onSwitchIntent(action.to!) : undefined;
  return (
    <Button
      variant={TONE[action.tone]}
      size="lg"
      loading={busy}
      data-testid={`mb-action-${action.key}`}
      onClick={() => onAction(action)}
      onPointerEnter={intent}
      onFocus={intent}
      iconEnd={action.key === "manage" || action.key === "history" ? <ArrowUpRight aria-hidden="true" /> : undefined}
    >
      {action.label}
    </Button>
  );
}

function PlanCard({ view, ctx, busy, onAction, onSwitchIntent }: { view: MembershipView; ctx: DateCtx; busy: PlanAction["key"] | null; onAction: (a: PlanAction) => void; onSwitchIntent?: (to: "monthly" | "yearly") => void }) {
  const copy = planCardCopy(view, ctx);
  const pill = membershipPill(view, { locale: ctx.locale, timeZone: ctx.timeZone, now: ctx.now });
  const strip = trialStrip(view, ctx);
  const pastDue = pastDueBanner(view, ctx);
  const actions = planActions(view, ctx);
  const lifetimeNote = actions.some((a) => a.key === "get_lifetime") ? lifetimeOfferNote(view) : null;
  return (
    <section className="mb-card" aria-labelledby="mb-plan-h" data-testid="mb-plan" data-state={view.state}>
      <div className="mb-head">
        <div className="mb-head-text">
          <span className="mb-label">{PAGE.yourPlan}</span>
          <h3 id="mb-plan-h" className="mb-plan" data-testid="mb-plan-name">
            {copy.title}
          </h3>
          <span className="mb-line" data-testid="mb-plan-line">
            {copy.line}
          </span>
          <span className="mb-sub" data-testid="mb-plan-sub">
            {copy.sub}
          </span>
        </div>
        <span className="mb-pill" data-tone={pill.tone} data-testid="mb-pill">
          {pill.text}
        </span>
      </div>
      {strip ? (
        <div className="flex flex-col gap-1.5">
          <div
            className="mb-bar"
            role="progressbar"
            aria-label={strip.label}
            aria-valuemin={1}
            aria-valuemax={strip.of}
            aria-valuenow={strip.day}
            data-testid="mb-trial-strip"
          >
            <span style={{ width: `${Math.round((strip.day / strip.of) * 100)}%` }} />
          </div>
          <span className="mb-strip">{strip.text}</span>
        </div>
      ) : null}
      {pastDue ? (
        <Banner tone="bad" layout="note" live="assertive" data-testid="mb-pastdue">
          {pastDue}
        </Banner>
      ) : null}
      {view.notes.includes("admin_no_membership") ? <p className="mb-sub m-0">{PAGE.adminNote}</p> : null}
      <div className="mb-actions">
        {actions.map((a) => (
          <ActionButton key={a.key} action={a} busy={busy === a.key} onAction={onAction} onSwitchIntent={onSwitchIntent} />
        ))}
      </div>
      {lifetimeNote ? (
        <p className="mb-sub m-0" data-testid="mb-lifetime-note">
          {lifetimeNote}
        </p>
      ) : null}
    </section>
  );
}

function IncludedList({ view }: { view: MembershipView }) {
  const incl = includedList(view);
  return (
    <section className="mb-card" aria-labelledby="mb-incl-h" data-testid="mb-included">
      <h3 id="mb-incl-h" className="mb-label">
        {incl.title}
      </h3>
      <ul className="mb-incl">
        {INCLUDED_ITEMS.map((t) => (
          <li key={t}>
            <span className="mb-mark" data-mark={incl.mark} aria-hidden="true">
              {incl.mark === "check" ? "✓" : "+"}
            </span>
            <span>{t}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A store holds the card and the receipts: we have neither, so the card says where they are. */
function StoreBillingCard({ store }: { store: StoreBillingCopy }) {
  return (
    <section className="mb-card" aria-labelledby="mb-bill-h" data-testid="mb-billing">
      <h3 id="mb-bill-h" className="mb-label">
        {PAGE.billing}
      </h3>
      <p className="mb-sub m-0" data-testid="mb-billing-store">
        {store.details}
      </p>
    </section>
  );
}

function BillingCard({ view, details, ctx, onAction }: { view: MembershipView; details: DetailsState; ctx: DateCtx; onAction: (a: PlanAction) => void }) {
  const portal = view.actions.portal;
  const manage: PlanAction = { key: "manage", label: PAGE.manageBilling, tone: "text" };
  const update: PlanAction = view.actions.updatePayment ? { key: "update_payment", label: PAGE.update, tone: "secondary" } : { key: "manage", label: PAGE.update, tone: "secondary" };
  return (
    <section className="mb-card" aria-labelledby="mb-bill-h" data-testid="mb-billing" aria-busy={details.status === "loading" || undefined}>
      <div className="mb-billhead">
        <h3 id="mb-bill-h" className="mb-label">
          {PAGE.billing}
        </h3>
        {portal ? (
          <Button variant="text" size="md" onClick={() => onAction(manage)} iconEnd={<ArrowUpRight aria-hidden="true" />} data-testid="mb-manage">
            {PAGE.manageBilling}
          </Button>
        ) : null}
      </div>
      {details.status === "loading" ? (
        <div className="flex flex-col gap-3" data-testid="mb-billing-skeleton">
          <span className="mb-sk block h-3 w-2/5" />
          <span className="mb-sk block h-3 w-3/5" />
          <span className="mb-sk block h-3 w-1/2" />
        </div>
      ) : details.status === "error" || details.data.degraded ? (
        <Banner
          tone="warn"
          layout="note"
          data-testid="mb-billing-degraded"
          action={
            portal ? (
              <Button variant="secondary" size="sm" onClick={() => onAction(manage)}>
                {PAGE.openPortal}
              </Button>
            ) : undefined
          }
        >
          {PAGE.degraded}
        </Banner>
      ) : (
        <>
          <div className="mb-cardrow">
            <span className="mb-cardtext">
              <span data-testid="mb-card-line">{cardLine(details.data.card)}</span>
              {/* Only under a card: "No card on file yet" over "Card on file…" contradicted itself (verify-1 UI 3). */}
              {details.data.card ? <span>{PAGE.cardOnFile}</span> : null}
            </span>
            {portal ? (
              <Button variant="secondary" size="md" onClick={() => onAction(update)} data-testid="mb-card-update">
                {update.label}
              </Button>
            ) : null}
          </div>
          {/* A table only when it has rows: an empty role="table" fails axe aria-required-children (verify-2 M8 run). */}
          <div role={details.data.invoices.length === 0 ? undefined : "table"} aria-label={details.data.invoices.length === 0 ? undefined : PAGE.invoices} data-testid="mb-invoices" className="mb-invs">
            {details.data.invoices.length === 0 ? (
              <p className="mb-sub m-0 py-3">{PAGE.noInvoices}</p>
            ) : (
              details.data.invoices.map((i) => (
                <div className="mb-inv" role="row" key={i.paymentId}>
                  <span role="cell" className="mb-num mb-c-date text-cb-text-soft">
                    {shortDate(i.date, { ...ctx, now: new Date(0) })}
                  </span>
                  <span role="cell" className="mb-desc mb-c-desc">
                    {i.paymentId === TRIAL_ROW_ID ? (
                      i.description
                    ) : i.invoiceUrl ? (
                      <a href={i.invoiceUrl} target="_blank" rel="noopener noreferrer" onClick={() => trackSettings("invoice_downloaded", {})}>
                        {i.description}
                      </a>
                    ) : (
                      <a
                        href={`/api/billing/invoices/${encodeURIComponent(i.paymentId)}`}
                        download
                        data-testid="mb-invoice-link"
                        onClick={() => trackSettings("invoice_downloaded", {})}
                      >
                        {i.description}
                      </a>
                    )}
                  </span>
                  <span role="cell" className="mb-num mb-c-amt text-right">
                    {invoiceAmount(i.amountCents, i.currency)}
                  </span>
                  <span role="cell" className="mb-wide mb-c-st text-right">
                    <span className="mb-pill" data-tone={i.status === "paid" ? "good" : i.status === "failed" ? "bad" : undefined}>
                      {INVOICE_STATUS_LABEL[i.status]}
                    </span>
                  </span>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </section>
  );
}

export function MembershipBody(props: MembershipBodyProps) {
  const { view, state, details, ctx } = props;
  if (state === "error" || (!view && state !== "loading")) {
    return (
      <Banner
        tone="bad"
        layout="note"
        live="assertive"
        data-testid="mb-error"
        action={
          <Button variant="secondary" size="sm" onClick={props.onRetry}>
            {PAGE.tryAgain}
          </Button>
        }
      >
        {PAGE.loadError}
      </Banner>
    );
  }
  if (state === "loading" || !view) {
    return (
      <div aria-busy="true" className="mb-grid" data-testid="mb-loading">
        <div className="mb-card">
          <span className="mb-sk block h-2.5 w-20" />
          <span className="mb-sk block h-7 w-52" />
          <span className="mb-sk block h-3 w-3/5" />
          <span className="mb-sk block h-11 w-64" />
        </div>
        <div className="mb-card">
          <span className="mb-sk block h-3 w-2/5" />
          <span className="mb-sk block h-3 w-3/4" />
        </div>
      </div>
    );
  }
  const billing = view.state !== "free";
  const store = storeCopyOf(view);
  return (
    <div className="flex flex-col gap-3.5">
      {props.refreshFailed ? (
        <Banner
          tone="warn"
          layout="bar"
          data-testid="mb-refresh-failed"
          action={
            props.onReload ? (
              <Button variant="secondary" size="sm" onClick={props.onReload}>
                {PAGE.reload}
              </Button>
            ) : undefined
          }
        >
          {PAGE.refreshFailed}
        </Banner>
      ) : null}
      {view.notes.includes("paywall_off") ? (
        <Banner tone="info" layout="bar" data-testid="mb-paywall-off">
          {PAGE.paywallOff}
        </Banner>
      ) : null}
      <div className="mb-grid">
        <div className="mb-col">
          <PlanCard view={view} ctx={ctx} busy={props.busy ?? null} onAction={props.onAction} onSwitchIntent={props.onSwitchIntent} />
          <IncludedList view={view} />
        </div>
        {billing ? (
          <div className="mb-col">
            {store ? <StoreBillingCard store={store} /> : <BillingCard view={view} details={details} ctx={ctx} onAction={props.onAction} />}
          </div>
        ) : null}
      </div>
    </div>
  );
}
