# Backend compliance: C1, C4, C5, C14, C15 and the texts

What the server side of this branch changes so that Apple and Google have no reason to refuse the apps. The numbers are the rows of "Conflicts" in `store/compliance-checklist.md`. State: 25 December 2026, not deployed.

**The texts in [section 7](#7-needs-the-owners-approval-before-it-is-deployed) need the owner's approval before they are deployed.** They are live as soon as this branch is deployed; no switch holds them back.

## 1. Switches

| Name | Where | Default | At launch |
|---|---|---|---|
| `COACH_AI_PERMISSION` | web project **and** worker, the same value | `native`: only requests of the apps need the permission; the website works as before | `everyone`, on both, before the apps are submitted |

There is no switch for C1, C4 and C14: they are always on. The other native switches (`BILLING_STORE_PURCHASES` and so on) are in `store/owner-steps.md`, step 23.

## 2. Deploy order

1. Owner approves section 7, or changes the texts.
2. As the owner of the database branch, run `packages/db/scripts/roles/replay_worker.p14.sql` and `packages/db/scripts/roles/socket.p14.sql` (in production also through `packages/db/sql/production/order.json`). They give the worker and the game server the right to read one column, `user_settings.consent`. No migration.
3. Deploy web, worker and game server.
4. Set `COACH_AI_PERMISSION=everyone` on the web project and in the worker's environment, then deploy both again.

If step 2 is forgotten, nothing breaks for players. The worker and the game server cannot read the choice, so they drop their analytics events. They never send without consent.

## 3. C1: analytics only with consent

**Rule.** A server sends an event about an account only when the account's stored choice (`user_settings.consent`) allows analytics. "Never asked" counts as no. The rule is one function, `packages/domain/src/consent/analytics.ts`; the three senders are `apps/web/lib/analytics/server-capture.ts`, `apps/web-socket/src/obs/posthog.ts` and `apps/analysis-worker/src/obs/posthog.ts`. A test fails when web code sends to PostHog in another way.

**Exceptions.** Twelve events are needed to run the service. With consent they are sent as before. Without it they are sent as `system:service`, without a person profile and without any reference to the account. The reason of each one is written in `packages/analytics/src/service-events.ts`:

| Group | Events |
|---|---|
| Payment and sign-in | `webhook_processed`, `billing_refreshed`, `billing_degraded`, `trial_started`, `subscription_activated` |
| Abuse and cost | `trial_ledger_hit`, `coach_breaker_tripped` |
| Delivery | `notification_sent`, `notification_failed` |
| Account | `account_created`, `account_delete_completed`, `account_delete_failed` |

**Effect on the dashboards.** Event names are unchanged. Counts of the twelve events stay complete. All other server events now count only people who allowed analytics, so those numbers fall on the day of the deploy. Funnels per person work only for people with consent; `account_created` never has a person, because the account exists before its owner can be asked.

**Browser choice and account choice.** The website stores the choice on the account when a signed-in person answers the consent card. The apps must do the same (`source: "app"`).

**PostHog alias at the move to production.** `apps/web/scripts/launch/posthog-alias.ts` follows the same rule and joins only people whose stored choice allows it. See decision 14 in section 7.

**Store forms.** `store/app-store.md` (section on privacy labels) and `store/play-store.md` (data safety) have two versions, for C1 open and C1 fixed. After this deploy the version "C1 fixed" is right.

**Not changed.** `share_page_viewed` on a cached public page has no account behind it. Audit rows, billing rows and logs stay in our own database.

## 4. C5: the AI provider has a name

- `apps/web/lib/coach/ai-provider.ts` is the one place with the name: OpenRouter. The privacy page has a section "The AI coach" (`/privacy#ai-coach`) and a row in the table of processors. `legal.test.ts` now demands the name instead of forbidding it.
- With `COACH_AI_PERMISSION=everyone` the website asks "Let the Coach Use AI?" at the first question. "Not Now" sends nothing. The answer is stored on the account and is valid in the apps too. Settings, Account, Privacy gets a switch.
- Without permission: a question gets 403 `forbidden` with `reason: "ai_permission_required"`; a hint and the text of a review come from our templates, without a model. **Members who never answered lose the AI text of new reviews until they allow it.** That is the price of the rule for old web accounts.
- The privacy text follows the switch: it says either "in the apps we ask" or "we ask". Pages take the value at build time, so change the switch together with a deploy.
- If more data goes to the model, or another company gets it, raise `AI_PERMISSION_VERSION`. Every person is then asked again.

What is sent, checked in the code: position, moves, opening, result, engine results, rating **range**, the question and the conversation. For general questions also a summary of recent games, training and frequent mistakes. Not sent: name, username, email address, account number.

## 5. C4 and R28: legal texts as data

`GET /api/content/legal/{id}` is public, needs no cookie and is cached for one hour.

| Parameter | Values |
|---|---|
| `id` | `terms`, `privacy`, `cookies`, `licenses`, `delete-account` |
| `audience` | `app` (default) or `web` |
| `platform` | optional, `ios` or `android`: names only this store |

Help stays where it was: `GET /api/help?platform=ios` or `android`.

The answer has a title, dates (`null` until the owner writes them) and sections with blocks of three kinds: `paragraph`, `list` and `table`. A text run can have a link. The contract is `packages/contracts/src/http/legal.ts`. The website's pages render the same documents (`apps/web/content/legal/*.ts`); the only difference is the reader.

For an app the documents have no web price, no web checkout, no money-back guarantee and no link to `/pricing`. `content/legal/api.test.ts` checks this for every document.

**What the apps have to do:**

- Always send `audience=app` and the platform.
- Open links to `/terms`, `/privacy`, `/cookies`, `/licenses` and `/delete-account` as native pages, never in the browser. The website's menu leads to prices.
- Leave out a block of an unknown kind.
- Add the licence texts of their own packages to `licenses`. The server does not know them.

## 6. C14 and C15

**Report for shared positions.** `POST /api/reports` takes `{ "targetType": "shared_position", "targetRef": "<share code>", "reason": "abuse" | "inappropriate_name" | "other", "note"?: "…" }`, with an `Idempotency-Key`, from every signed-in account, with or without a membership.

- 201 is new, 200 with `duplicate: true` is a repeat within 24 hours, 404 is an unknown or stopped share, 400 `self` is the person's own share. The limit of 20 reports a day is shared with the other kinds.
- The row keeps who shared the position, also when the page hides the name. No migration: it is stored as `POSITION` with the share code.
- `/s/<code>` shows "Report Position" to everyone except the person who shared it. Signed out it opens a mail to `hello@playchess.tech` with the link in it. The apps should do the same.
- `/admin/reports` shows the sharer and the note, and links to the shared page.

**Taking a position down.** In `/admin/reports` a report of a shared position has the button "Take Down". It asks once, then calls `POST /api/admin/shares/{code}/take-down`: the link stops for everybody and for good (410), the page and the picture leave the cache, and the audit log gets `moderation.share_taken_down` with the code. The report stays open until the admin closes it. The person can share the position again under a new code; suspend the member through a player report when that happens.

**Old tournament route.** `POST /api/tournament/create` stays, because the old admin form and the old e2e test use it. It now refuses a name or description with a blocked word (400), with the filter of names and bios.

**Photos** are not checked by a program. The checklist asks the owner for a daily look at new ones.

**C15.** The comment in `packages/contracts/src/http/account.ts` was already right when this work reached it: deleting an account cannot end a subscription of the App Store or of Google Play. The iOS link list belongs to the iOS work.

## 7. Needs the owner's approval before it is deployed

The texts are proposals, written from `store/privacy-and-terms-draft.md`. They are not legal advice.

### Texts that are in the branch now

| No. | Text | Where | What to check |
|---|---|---|---|
| 1 | Acceptable use: what is not allowed in names, bios, notes and tournaments; no engine help | `terms.ts`, `acceptable-use` | Google wants this clause (C9) |
| 2 | "We look at reports within 24 hours. We can remove content, limit an account or close it." | same | **A promise you must keep every day.** Alternative: "without delay" |
| 3 | Memberships bought in the apps: price, renewal, trial, refund, deletion | `terms.ts` | One trial per person is our rule on the website only; the stores decide themselves (C8) |
| 4 | "The apps": Apple and Google are not parties; Apple's standard licence applies | `terms.ts`, `the-apps` | |
| 5 | The coach's texts can be wrong and are for learning chess | `terms.ts`, `content-and-games` | |
| 6 | Age: 16, or younger with a parent's consent (unchanged) | `terms.ts`, `privacy.ts` | Must fit the age rating in both stores (C2) |
| 7 | The AI coach: OpenRouter, what is sent and what not, kept for 180 days | `privacy.ts`, `ai-coach` | "Only providers that do not collect the data we send" is our request setting `data_collection: "deny"`. OpenRouter has a separate, stricter setting for zero data retention (`zdr`), which we do not use |
| 8 | "All others work for us under contracts that ask for the same protection as this page." | `privacy.ts`, `processors` | True only when a data processing agreement exists with **every** company in the table |
| 9 | "We do not sell your data. We do not use it for advertising. We do not follow you across other companies' apps or websites." | `privacy.ts`, `how-we-use-it` | Must stay true; the store forms say the same |
| 10 | Analytics only with permission; service counts without anything that points to a person | `privacy.ts` | Matches C1 |
| 11 | Notifications, store purchases, sign-in records, hosting logs | `privacy.ts` | |
| 12 | Licences page for the apps: Chal, fonts, icons, own sounds | `licenses.ts` | |

### Gaps only the owner or a lawyer can fill

These places render nothing until they are filled in `apps/web/components/marketing/OwnerContent.tsx`. Nothing was invented.

- the legal entity with address, the governing law, and the two dates of each document
- liability and warranty; when we may suspend an account; who owns user content and which licence we get
- further conditions for an account and for age
- how many days the hosting service keeps its logs
- which companies run the coach's models now
- transfers of data outside the EU and the UK with the legal basis, and a representative there if the law asks for one
- rights under the applicable law and the complaint to a regulator
- how long trial hashes and store purchase numbers are kept
- who made the chess pieces, when and with what (C6)

### Decisions

- 13: switch `COACH_AI_PERMISSION=everyone` on in production before the apps are submitted (section 4 says what it costs).
- 14: PostHog alias at the move to production. Keep the rule (people without a stored yes start as new persons), or approve one run for all old accounts. Recommendation: keep the rule.
- 15: done. The admin button for shared positions is in this branch (section 6).
