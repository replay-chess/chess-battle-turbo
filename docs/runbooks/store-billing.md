# Store billing runbook (App Store and Google Play)

How the server takes purchases made inside the iOS and Android apps, what the owner sets up in App Store Connect, Play
Console and Google Cloud, how to turn it on, and what to do when a member has a problem. The web's own payments are in
`billing.md`; nothing there changes. The click-by-click order for the first release is in
`docs/native/store/owner-steps.md` (steps 12, 15, 16, 20, 21, 23), the product texts in `docs/native/store/app-store.md`
(section 6) and `play-store.md` (section 8).

**Off by default.** Without `BILLING_STORE_PURCHASES=on` the two purchase endpoints and the two webhooks answer
`503 not_configured`, `/api/me` sends no `storeToken`, and the daily task does nothing. Web billing is the same with it on
or off.

**No price is stored or sent anywhere.** The server knows product ids only; the stores show their own localized price, and
the web shows no amount for a store membership.

## How it works

| Piece | Where |
|---|---|
| Purchase from the app | `POST /api/billing/iap/apple` `{ signedTransaction }`, `POST /api/billing/iap/google` `{ productId, purchaseToken }`; signed-in member, 20 a minute, safe to repeat |
| Messages from the stores | `POST /api/webhook/app-store` (Server Notifications V2), `POST /api/webhook/google-play` (Pub/Sub push) |
| Code | `apps/web/lib/billing/stores/` (the web provider's adapter does not know the stores, and the other way round) |
| Record | table `store_purchases`: one row per subscription or lifetime purchase, unique per store, so one purchase never serves two accounts. Google's purchase token is stored sealed (`ACCOUNT_DATA_KEYS`); its SHA-256 is the key |
| Membership | the member's `users` row, written by the same compare-and-set as the web's: `subscriptionId` `app_store:<original transaction id>` or `google_play:<hash>`, `billingProvider` the store |
| Whose purchase | `user.storeToken` of `/api/me`: a UUID made from the account reference and `HASH_PEPPER`. The apps pass it as `appAccountToken` (Apple) and `obfuscatedAccountId` (Google). It never changes, because the pepper never does |
| Daily task | `store-purchases` in `GET /api/cron/daily` |

**Apple.** The signed transaction carries its certificates. The server checks the whole chain against Apple's root
certificate, which is pinned in the code (`stores/apple/root.ts`), then the signature, the bundle id, the environment and
the product. With the App Store Server API key set it also asks Apple for the state as it is now, so a saved transaction
cannot hide a refund. Without the key a transaction is only trusted for 7 days after Apple signed it.

**Google.** The server reads the purchase from the Play Developer API and believes nothing else: a message only says which
purchase changed. It acknowledges a purchase after the member has it; Google refunds a purchase nobody acknowledged
within 3 days.

| Store says | Membership |
|---|---|
| Subscribed, free trial | `active` (with the trial's dates) |
| Auto-renew off | `active`, ends at the period's end |
| Billing grace period | `past_due`, access to the end of the grace period |
| Billing retry (Apple), account hold (Google) | `past_due` / `on_hold`, no access |
| Paused (Google) | `paused`, no access |
| Expired | `expired` |
| Refunded, revoked, voided | `cancelled` at once; the same transaction can never give access again |
| Lifetime | `active`, no end |

**Order and repeats.** Every message has an id that is handled once (`webhook_events`). Every statement carries the time
the store made it, and an older one never replaces a newer one, so late, repeated and crossed messages are harmless.

**Two memberships at once.**

- A live web subscription keeps the member's row. A store subscription bought beside it is recorded and flagged (audit
  `billing.store_purchase_beside`; the app gets `result: "beside_web"`), and takes over by itself when the web one ends.
- A store **lifetime** takes the row at once. The web subscription is then ended by the server: at the end of its paid
  period, or at once when its payment is failing (audit `billing.store_purchase_replaces_web`). Nothing is refunded; that
  stays a support decision (`billing.md`, 15-day guarantee).
- `POST /api/checkout` refuses a member whose membership a store bills, lifetime included, also while the store is still
  trying to collect a payment.

**Trials.** The store decides who gets its free trial. The server records every store trial in the trial ledger, so the
same person gets no second trial on the web. The other way round it cannot refuse: a person who had the web trial and
takes the store's gets it, and the audit log shows `billing.store_trial_repeat`. The apps should leave the offer out when
`entitlement.trial.eligible` is false (Android: choose the base plan without the offer; iOS: the store applies its own
offer).

**What a member sees.** `managedBy` (`app_store`, `google_play`, `web`) in the membership and in `/api/me` for store
members. Cancel, switch, pause and card are off for a store membership, on the web too; the page links to the store
instead. The endpoints behind those buttons answer 409 `managed_by_store`.

**Deleting an account.** Only the buyer can cancel a store subscription, so nothing is cancelled and the dialogs say so
before the deletion. The purchase record stays without the member. If the same person makes a new account, the app's
"Restore purchases" gives it back to them.

### Answers the apps get

| Answer | Meaning |
|---|---|
| 200, `result: applied` | the membership is this purchase |
| 200, `beside_web`, `beside_store` | recorded, another membership holds the row |
| 200, `pending` | Google has no money yet; nothing recorded; the app sends the token again when Play reports it bought |
| 200, `not_active` | genuine, but over |
| 400 `validation_failed`, reason `purchase_invalid` / `purchase_product_unknown` / `purchase_wrong_environment` | forged or another app's; a product we do not sell; a test purchase on the live server or the reverse |
| 409 `conflict`, reason `purchase_in_use` | belongs to another ReplayChess account |
| 409 `conflict`, reason `purchase_unbound` | bought without the app's account token (see "Known limits") |
| 409 `conflict`, reason `purchase_stale` | an old transaction and no way to ask Apple |
| 502, 503 | try again later |

Every 200 means the server has it: only then may the iOS app call `transaction.finish()`.

## Turning it on

Do each step on dev first (sandbox), then on production.

1. **Database first.** Apply the migration `20261225110000_store_purchases` with `prisma migrate deploy` before the code
   goes live. The deletion of an account and its preview read the table even with the switch off. Then run
   `scripts/db/check-grants.ts`: `replay_app` needs read and write on `store_purchases`, `replay_backup` read. In
   production both come from the default privileges.
2. Set up App Store Connect (next section) and Play Console with Google Cloud (the one after).
3. Set the environment variables (table below) and deploy. `BILLING_STORE_PURCHASES=on` comes last.
4. Vercel → Firewall: no challenge or bot rule may match `/api/webhook/*`. The stores cannot solve a challenge.
5. Play Console → Monetization setup → Send test notification. App Store Connect has no such button (only the App Store
   Server API has the request), so there the first sandbox purchase of step 6 is the test. Both must show up:

   ```sql
   SELECT provider, type, status, error, "receivedAt" FROM webhook_events
   WHERE provider IN ('app_store', 'google_play') ORDER BY "receivedAt" DESC LIMIT 20;
   ```

6. Buy each product once with a sandbox account and check that the membership page names the store.
7. Look at the next daily run (`GET /api/cron/daily`): the task `store-purchases` must report `problems: 0`. Otherwise the
   log line "store purchases are on but not fully configured" names what is missing.

**Do not turn it off again** once a member has a store membership: their rows would stop moving, and a subscription that
ended would keep its access. To stop selling, remove the products from sale in both stores, or ship the apps with
`RC_STORE_PURCHASES` off.

### Environment variables (web only)

| Name | Value |
|---|---|
| `BILLING_STORE_PURCHASES` | `on` |
| `APP_STORE_BUNDLE_ID` | `tech.playchess.app` |
| `APP_STORE_APPLE_ID` | the app's numeric Apple ID. Production messages are refused without it |
| `APP_STORE_PRODUCT_ID_MONTHLY`, `_YEARLY`, `_LIFETIME` | the product ids, in full |
| `APP_STORE_ISSUER_ID`, `APP_STORE_KEY_ID`, `APP_STORE_PRIVATE_KEY` | the In-App Purchase key; all three or none. Recommended |
| `GOOGLE_PLAY_PACKAGE_NAME` | `tech.playchess.app` |
| `GOOGLE_PLAY_PRODUCT_ID_MONTHLY`, `_YEARLY` | `productId:basePlanId`, for example `coaching:monthly` |
| `GOOGLE_PLAY_PRODUCT_ID_LIFETIME` | the one-time product's id |
| `GOOGLE_PLAY_SERVICE_ACCOUNT` | the service account's JSON key, as it is or as base64 |
| `GOOGLE_PLAY_PUBSUB_AUDIENCE`, `GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT` | the audience and the service account of the push subscription, exactly as set there |
| `IAP_SANDBOX_USER_REFS` | production only: account references whose test purchases count, separated by commas |
| `APPLE_SIGNIN_CLIENT_ID`, `_TEAM_ID`, `_KEY_ID`, `_PRIVATE_KEY` | Sign in with Apple, all four or none; works without the switch |

Already there and needed: `HASH_PEPPER` (32 characters or more, never changed: every store token comes from it) and
`ACCOUNT_DATA_KEYS`. A half-set group is refused (503), never guessed. Private keys may have real line breaks, `\n`, or be
base64 of the whole file.

## App Store Connect (owner)

1. **Business**: accept the Paid Apps agreement and fill in bank and tax. Purchases do not work before, not even in the
   sandbox.
2. **Subscriptions** → a group `Coaching` with the monthly and the yearly subscription **at the same level** (same
   content), each with an introductory offer: free, 1 week. **In-App Purchases** → lifetime as a **non-consumable**.
   Family Sharing stays off: a shared purchase carries no account token.
3. **Subscriptions → Billing Grace Period**: 16 days, all renewals, sandbox too.
4. **App Information**: note the numeric Apple ID. Under **App Store Server Notifications**, version 2:
   - production: `https://www.playchess.tech/api/webhook/app-store`
   - sandbox: the dev site's `/api/webhook/app-store` while building; the production address before the review, because
     Apple's reviewers buy in the sandbox against the live server.
5. **Users and Access → Integrations → In-App Purchase**: generate a key, download the `.p8` once, note the key id and
   the issuer id. This key gives the server the App Store Server API. It is not the App Store Connect API key.
6. **Users and Access → Sandbox**: test accounts.
7. **Offer codes**: do not hand any out yet. A code redeemed outside the app has no account token (see "Known limits").

## Play Console and Google Cloud (owner)

1. **Products** (possible after the first bundle is uploaded): one subscription with two auto-renewing base plans, monthly
   and yearly, each with a free-trial offer of 7 days for new customers; lifetime as a one-time product. Turn on the
   grace period and account hold.
2. **Google Cloud**: enable the **Google Play Android Developer API** and create a service account with a JSON key. It
   needs no Google Cloud role.
3. **Play Console → Users and permissions**: invite that service account for this app with "View financial data, orders,
   and cancellation survey responses" and "Manage orders and subscriptions". It can take a day to work; until then the
   server logs 401 or 403 from Google and the app gets a 502.
4. **Pub/Sub**: a topic; `google-play-developer-notifications@system.gserviceaccount.com` as Pub/Sub Publisher on it; a
   second service account without any role; a **push** subscription to
   `https://www.playchess.tech/api/webhook/google-play` with authentication on, signed by that second account. The
   audience and the account's address go into `GOOGLE_PLAY_PUBSUB_AUDIENCE` and `GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT`.
   Acknowledgement deadline 30 seconds, retry with exponential backoff.
5. **Monetization setup → Real-time developer notifications**: the topic's full name, content **"Subscriptions, voided
   purchases, and all one-time products"**. Without voided purchases the server learns of a refund a day later from
   the daily task, and not at all when the refund left the subscription running.
6. **License testing**: the testers' Google accounts. Their purchases are test purchases (like Apple's sandbox).

One app has one topic, so dev needs a second push subscription on the same topic, to the dev site's address, with the dev
values in the dev project.

## Sign in with Apple: revoking on deletion

Apple requires an app with Sign in with Apple to revoke the token when the account is deleted. The iOS app asks Apple
for a fresh authorization code and sends it as `appleAuthorizationCode` with `DELETE /api/me`; the server exchanges and
revokes it after the deletion.

- Apple Developer → Keys → a key with **Sign in with Apple** for the primary App ID `tech.playchess.app`.
- `APPLE_SIGNIN_CLIENT_ID` is the **app's bundle id**, not the Services ID Clerk uses for the web: the code comes from the
  app.
- The code is valid for 5 minutes and is never stored. Three tries, then the log line `account.apple_revoke_failed`; the
  deletion itself is not held up. The person can also remove the app under Settings → their name → Sign in with Apple.

## Test purchases

| Where the app runs | Apple environment | Server that takes it |
|---|---|---|
| Xcode with the `.storekit` file | local, signed by Xcode | none: Apple did not sign it |
| Development build, TestFlight, App Review | Sandbox | dev; production only for `IAP_SANDBOX_USER_REFS` |
| App Store | Production | production |

Google: purchases by license testers are test purchases, the rest are real. A live purchase is refused by dev.

`IAP_SANDBOX_USER_REFS` holds `users."referenceId"` of the review accounts. Anyone on that list can have a membership for
free with a sandbox account, so keep it short and empty it when no review is running. Sandbox time runs fast: a month
takes minutes, and a subscription renews only a few times.

## Everyday cases

**A member says they paid and have nothing.** Ask which store, then:

```sql
SELECT p.store, p."planKey", p.status, p."rawStatus", p.environment, p."currentPeriodEnd", p."acknowledgedAt", p."checkedAt"
FROM store_purchases p JOIN users u ON u.id = p."userId" WHERE u."referenceId" = '<reference>';
```

- A row with `active`, but the membership is the web's: they pay twice. Cancel the web one, or tell them to cancel in the
  store.
- No row: the app has not reached the server, or only the store's own message has (then the purchase is there without a
  member). In both cases they open the app and use "Restore purchases".
- "This purchase belongs to another ReplayChess account": they bought it while signed in to another account. They sign in
  to that one. When they buy the next period from the new account, the purchase moves by itself.

**Refunds.** Only the store refunds (reportaproblem.apple.com; Google Play order history, or Play Console → Order
management for you). The 15-day guarantee's button does not exist for store purchases. A refund ends the access at once.

**The store sent a message that failed.** Apple tries again five times over several days (in the sandbox not at all),
Pub/Sub for up to 7 days. The daily task asks both stores about every live purchase anyway, least recently checked first.
Every message is safe to send again.

**What the daily task does**

1. ends web subscriptions that a store lifetime replaced and that could not be ended before (`webPending` counts those
   still waiting: look at the web provider if it stays above 0);
2. asks the stores about live purchases, and acknowledges Google purchases that are not yet;
3. marks an Apple subscription expired when its period ended 72 hours ago, nobody told us of a renewal and Apple cannot be
   asked (`rawStatus` `unconfirmed`). A later renewal message brings it back.

**Audit log**: `billing.store_refund`, `billing.store_purchase_beside`, `billing.store_purchase_replaces_web`,
`billing.store_trial_repeat`.

**Keys**: `rotate-secrets.md`. Google purchase tokens are sealed again with the newest `ACCOUNT_DATA_KEYS` key by the daily
task, so keep the old key in the ring until it has run twice.

## Known limits

- **Purchases without an account token** are refused (`purchase_unbound`), because nobody could prove whose they are: offer
  codes redeemed in the App Store, purchases started from the App Store or Play Store page, family-shared ones. The apps
  must start every purchase themselves.
- **A second trial** in a store after the web's cannot be refused, only noted.
- **No trial reminder** is sent for a store trial. Apple and Google send their own messages.
- **Apple's certificates** are checked for chain, purpose, validity and signature, not against a revocation list. Apple's
  root is pinned; a new Apple root needs a code change.
