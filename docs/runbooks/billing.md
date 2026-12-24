# Billing runbook

Billing provider move (2026-12-23, `docs/decisions.md` "Billing provider move"). Payments run through **Polar**
(polar.sh, merchant of record) behind the provider-neutral module in `apps/web/lib/billing/`; only
`apps/web/lib/billing/providers/polar/` talks to Polar's API. How to keep the webhook healthy, rotate its secret,
refund under the 15-day guarantee, handle a dispute, move to a new Polar API version, and ride out a Polar outage.

Purchases made in the iOS and Android apps are billed by the App Store and Google Play: `store-billing.md`. A member's
page says who bills (`managedBy`); nothing in this file applies to a store membership.

Accounts: the Polar organizations (`replay-chess`) belong to the owner's main email; use **Claude in Chrome** for the
dashboard. Sandbox (dev, local, e2e): https://sandbox.polar.sh. Production: https://polar.sh. Never print an access
token or a webhook secret; set them in the Vercel project (and the worker env where it needs them) only.

## How it fits together

| Piece | Where |
|---|---|
| Webhook | `POST /api/webhook/billing`: Standard Webhooks signature (HMAC-SHA256 over `id.timestamp.body`, ±300 s) verified on the raw body before any database statement; `401` on a bad signature, `503 not_configured` without a secret; claimed once by `webhook-id` in `webhook_events`; applied by `lib/billing/webhook-apply.ts` |
| Activation | `/checkout/activating?checkout_id=…` reads the checkout server-side (only the viewer's own) and applies it |
| Refresh | `POST /api/billing/refresh` re-reads the viewer's own subscription |
| Reconcile | daily cron task `membership-reconcile` (`GET /api/cron/daily`): up to 50 members a day, least recently confirmed first |
| Env | `POLAR_ACCESS_TOKEN`, `POLAR_SERVER` (`production` only in production), `POLAR_WEBHOOK_SECRET`, `POLAR_WEBHOOK_SECRET_PREVIOUS`, `POLAR_PRODUCT_ID_MONTHLY` / `_YEARLY` / `_LIFETIME`, `BILLING_RETURN_ORIGIN`, `BILLING_PAYWALL` |
| Organization settings | default tax behaviour `inclusive` (prices include tax), benefit revocation grace period 7 days (past due) |

Every write to a member's row is a compare-and-set on the provider object's own modification time, so redelivered,
duplicate and out-of-order events are harmless: redeliver freely.

Useful reads (no PII in either table):

```sql
-- Recent billing deliveries and their outcome (applied | ignored | stale | unmatched | error).
SELECT "eventId", type, status, error, "eventTime", "receivedAt" FROM webhook_events
WHERE provider = 'polar' ORDER BY "receivedAt" DESC LIMIT 50;
-- Billing audit trail (refunds, lifetime upgrades, disputes).
SELECT at, action, "targetType", "targetId", meta FROM audit_logs
WHERE action LIKE 'billing.%' ORDER BY at DESC LIMIT 50;
```

## Webhook endpoint disabled

Polar disables an endpoint after **10 consecutive failed events** (non-2xx or no answer within 10 s; a retry that
later succeeds does not count) and emails every organization member. While it is disabled, new events are skipped,
not queued. Payload history is kept 90 days; older events cannot be redelivered.

1. **Find the cause first.** Usual suspects: `401` (wrong or rotated `POLAR_WEBHOOK_SECRET`), `503 not_configured`
   (missing env, or `POLAR_SERVER` does not match the app env), `503` during a maintenance mistake, or the deployment
   was down. Check Sentry and the Vercel runtime logs for `/api/webhook/billing`, and Polar → Settings → Webhooks →
   the endpoint → Deliveries for the response codes. Fix it and redeploy.
2. **Re-enable** the endpoint in the dashboard (or `PATCH /v1/webhooks/endpoints/{id}` with `enabled: true`).
3. **Redeliver** the failed and skipped events from the endpoint's Deliveries list (or
   `POST /v1/webhooks/events/{id}/redeliver`), oldest first. Redeliveries keep their original id, so events that did
   arrive earlier are answered from the claim and do nothing.
4. **Run the reconcile** to heal anything still behind: `curl -s -H "Authorization: Bearer $CRON_SECRET"
   https://<host>/api/cron/daily` (runs every daily task; each is idempotent). It reaches 50 members per run; for a
   longer outage run it again (each run moves on to the next least recently confirmed members) or ask affected members
   to open their membership page, which refreshes their own row.
5. Check `webhook_events` (above): new rows `applied` or `ignored`, no `error`.

## Webhook secret rotation

Polar generates the secret (there is no way to choose it) and stops signing with the old one the moment it is reset.
The app accepts two secrets so the switch can be made safely.

1. Pick a quiet time. Deliveries that fail between the reset and the redeploy get `401` and Polar retries them
   (exponential backoff, 10 attempts), so keep that gap to minutes; the endpoint is disabled only after 10 events
   in a row fail.
2. In the Vercel project set `POLAR_WEBHOOK_SECRET_PREVIOUS` to the current secret.
3. Reset the secret (Polar → Settings → Webhooks → the endpoint → reset secret, or
   `PATCH /v1/webhooks/endpoints/{id}/secret`). Copy the new value straight into `POLAR_WEBHOOK_SECRET` and redeploy.
   Never paste it anywhere else.
4. Watch the endpoint's deliveries until they answer 2xx; redeliver anything that failed in the gap.
5. After a day with no `401`, remove `POLAR_WEBHOOK_SECRET_PREVIOUS` and redeploy.

A secret that may have leaked: rotate at once, the same way, and skip step 2 (the leaked secret must stop working).

## Refund within the 15-day money-back guarantee

The promise: a full refund on request within **15 days of the member's first paid charge** (the first subscription
charge after a trial converts or a no-trial purchase, or the lifetime purchase), **once per person**
(`MONEY_BACK_DAYS = 15`; the ledger survives account deletion).

Preferred: the script, which checks the window and the once-per-person ledger and issues the refund through the
billing adapter. It is a dry run unless `--apply` is given:

```bash
pnpm --filter web tsx scripts/billing/refund.ts --user <ref>           # dry run: shows the order, amount, eligibility
pnpm --filter web tsx scripts/billing/refund.ts --user <ref> --apply   # issues the full refund
```

`<ref>` is the member's user reference (from the support email's account page or the admin console), never an
email address in a shell history.

From the Polar dashboard instead (e.g. the script cannot reach the database): Orders → the member's first paid
order → Refund, full amount, reason **`satisfaction_guarantee`**. Check the window and that the member has no earlier
money-back refund (`users."moneyBackRefundedAt"`, `trial_ledger."moneyBackAt"`) first.

Either way, **the webhook ends access**: a full refund (`order.refunded`) of a subscription order cancels the
subscription now at the provider and applies the fresh snapshot (access ends at once); of the lifetime order, it
revokes lifetime. The first full refund inside the window records `users."moneyBackRefundedAt"` and
`trial_ledger."moneyBackAt"` and writes a `billing.refund` audit row. A partial refund is audited only; access is
kept. Outside the window, or a second request: refunds are at the owner's discretion; issue them from the dashboard
with reason `customer_request`.

A lifetime purchase by a subscriber refunds the unused part of their subscription's latest charge automatically
(`billing.lifetime_upgrade` audit); support does nothing for it.

## Disputes (chargebacks)

Polar is the merchant of record and answers disputes itself; it may also refund on its own to prevent one
(`dispute_prevention`, up to 60 days after the purchase), which ends the subscription and arrives as a normal refund.

- `dispute.created` / `dispute.updated` are audited (`billing.dispute`). A dispute **lost** or **prevented** on a
  lifetime order revokes lifetime; for a subscription, Polar ends the subscription itself and the webhook applies it.
- Answer Polar's evidence requests from the dashboard (Polar emails the organization). Useful evidence: the account's
  games and reviews after the purchase date (from the admin console), never more personal data than asked.
- A disputed order cannot be refunded; do not try to refund it to "settle" the dispute.
- Repeated disputes from one person: note it in the support log; the trial ledger already blocks a second trial.

## Quarterly Polar API version bump

Polar releases API versions in the first week of January, April, July and October; each version lives about nine
months (Next → Current → Deprecated → removed). A removed version answers `404` to every request, so a bump is
mandatory at least every two quarters. Today the app is pinned to **`2027-01`** (Current from 2027-01-11, removed
around July 2027).

1. Read Polar's changelog for the new version; list the breaking changes that touch checkouts, customers,
   subscriptions, orders, refunds, customer sessions, products, webhook payloads and endpoints.
2. Change `POLAR_API_VERSION` in `apps/web/lib/billing/providers/polar/info.ts` and adapt
   `providers/polar/{http,map,webhook}.ts`; update the e2e fake (`apps/web/e2e/mocks/polar/`) to the new shapes.
3. Run the adapter's unit tests and the billing e2e specs against the fake, then the sandbox run (`polar-setup.ts`
   against the sandbox organization, a real sandbox checkout of each product).
4. Deploy to dev, then change the **sandbox** webhook endpoint's `api_version` to the new version (dashboard or
   `PATCH /v1/webhooks/endpoints/{id}` with `api_version`); it applies to events created afterwards, and redeliveries
   keep their original version, so the adapter must read both for a while.
5. After production deploys, change the **production** endpoint's `api_version` the same way. Record the bump in
   `docs/decisions.md`.

## Provider outage

Symptoms: checkout, activation, refresh or the portal answer `502 upstream_unavailable`; webhooks stop arriving;
Polar's status page shows an incident.

- **Members keep access.** Entitlement is read from our own rows, never from the provider on a page view; an `active`
  row stays entitled until a webhook, an activation, a refresh or the reconcile changes it.
- **New buyers cannot pay.** If the outage is long, or a bug blocks paying members, turn the paywall off:
  `BILLING_PAYWALL=off` in the Vercel project and redeploy. Every signed-in user can then play; nothing in the
  database changes. Turn it back on (remove the variable or set `on`) and redeploy when Polar recovers.
- **After recovery:** check the endpoint is still enabled (10 failed deliveries in a row disable it; see above),
  redeliver anything that failed, and run the reconcile.
- A broken configuration looks like an outage but answers `503 not_configured` instead (missing env, or a
  `POLAR_SERVER` that does not match the app env); fix the env and redeploy.
