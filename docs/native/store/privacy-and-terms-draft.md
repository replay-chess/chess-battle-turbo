# Privacy and Terms: proposed changes for the apps

**Proposals only. The live files were not touched.** The owner approves the wording, best with a lawyer. "Now" is the text of `apps/web/content/legal/privacy.ts` and `terms.ts` on 25 December 2026.

Why it is needed: Apple 5.1.1(i) asks the policy to name all data, all uses, the third parties, how long we keep things and how to delete them. Apple 5.1.2(i) asks to "clearly disclose where personal data will be shared with third parties, including with third-party AI". Google asks the same (answer 10144311).

Text in {braces} is for the owner to fill in.

## 1. Changes to the Privacy page

### 1.1 "What we collect"

**Add to the list:**

> **Purchases in the apps.** When you buy a membership in the App Store or on Google Play, the store tells us which product you bought, when it started, when it ends or renews, whether it was cancelled or refunded, and a purchase number. We never see your card or your store password.

> **Notifications.** If you turn on notifications, we store the address of your device for messages (a push token from Apple or Google), a random number for the installation, the kind of device and the version of the app. We delete them when you turn notifications off, sign out or delete your account.

> **Questions to the coach.** The questions you ask, the answers you get and the reports you send about an answer.

> **Your photo.** Only if you add one. In the apps you choose one picture; we do not see your other photos.

**Replace** the line "Technical data".

- Now: "Technical data: requests, device type and errors. IP addresses are used for rate limits and abuse checks and stored only as a one-way hash."
- New:

> **Technical data:** requests, device type, app version and errors. We use IP addresses for rate limits and against abuse, and store them only as a one-way hash. Our sign-in service keeps the date, device and approximate place of each sign-in, taken from the IP address. Our hosting service keeps IP addresses and the addresses of requests, including search words, in its logs for {number} days. The apps never ask for your location, your contacts or your microphone.

Reason: "stored only as a one-way hash" is not the whole truth while Clerk and Vercel keep addresses. The processor table on the same page already says so for Vercel.

### 1.2 New section "The AI coach" (after "Linked chess accounts")

> **The AI coach**
>
> The coach's explanations are written by an AI model. We send the text to OpenRouter, Inc., which passes it to the company that runs the model we have chosen. At the moment these are: {names of the model companies, from the environment settings}.
>
> What is sent: the positions and moves of the game, the results of our chess engine, your question and the earlier questions of the same conversation. What is not sent: your name, username, email address or payment details. Please do not write personal details into a question.
>
> We tell OpenRouter to use only providers that do not keep the text or use it to train their models.
>
> The coach works only after you allow it. The apps ask once, before anything is sent. You can take the permission back at any time in Settings · Privacy. Everything except the coach and its texts keeps working.
>
> The coach can be wrong. You can report any answer with "Report This Answer". We keep questions and answers for 180 days, then delete them.

To check before publishing:

- The company's exact legal name and address, from OpenRouter's own terms.
- "do not keep the text": the code sends `data_collection: "deny"` (`packages/contracts/src/internal/openrouter.ts`). Compare the words with OpenRouter's description of this setting. If it only excludes training, say only that.
- "What is not sent": names are kept out on purpose (`apps/web/lib/coach/context.server.ts`, decision D15), and I found no rating in `apps/web/lib/coach/prompt.ts`. Let the builder of the coach confirm the whole list with one real request on dev.
- "180 days" is right (`COACH_MESSAGE_KEEP_DAYS` in the worker). The name of the settings page must be the one that is built.

### 1.3 "How we use it"

**Replace** the line about analytics.

- Now: "To understand which features are used, only if you allow analytics."
- **Version A**, right only after conflict C1 is fixed:

> To understand which features are used, only if you allow it. The events carry the reference number of your account, never your name or email.

- **Version B**, true for today's code:

> To run and improve the service, our servers record events such as "review finished", with the reference number of your account. Analytics in the app or browser runs only if you allow it.

I recommend A with the code change. With B, Apple's rule 5.1.1(ii) stays open.

**Add:**

> We do not use your data for advertising. We do not follow you across other companies' apps or websites.

### 1.4 The table of processors

**Replace two rows and add two.**

| Name | What for | Which data |
|---|---|---|
| OpenRouter, and the model companies named in "The AI coach" (instead of "An AI model provider") | Writes the coach's explanations, only after you allow it | Positions and moves, engine results, your questions. No name, no email |
| PostHog (instead of "under a random id") | Product analytics, only after you allow it | Pages and features used, under the reference number of your account |
| **Apple** (new) | App Store purchases, Sign in with Apple if you choose it, delivery of notifications on iPhone and iPad | Purchase details; the name and email address you share, which can be a hidden one; push token and the text of the notification |
| **Google** (one row for all, instead of the row for sign-in) | Google Play purchases, Sign in with Google if you choose it, delivery of notifications on Android (Firebase Cloud Messaging) | Purchase details; your Google account's email address and name; push token and the text of the notification |

**Correct the row of Clerk:** data "Email, name, password (hashed by Clerk), sign-in history **with device and approximate place**".

**Sentence under the table:**

> For purchases in an app, Apple and Google decide themselves how they use your data. Their own privacy policies apply. All others work for us under contracts that ask for the same protection as this page.

The last sentence answers Apple's demand to "confirm that any third party … will provide the same or equal protection". It must be true: check that a data processing agreement exists with each company.

### 1.5 "Your rights"

**Replace** the line about deletion.

> **Delete your account:** Settings · Account · Delete account, in the apps and on the website. If you cannot sign in, see [Delete Your Account](/delete-account). A subscription from the App Store or Google Play does not stop with your account: cancel it in the store first.

**Add:**

> **Take back a permission:** analytics and the AI coach in Settings · Privacy, notifications in Settings · Notifications or in the settings of your device.

### 1.6 "Retention"

**Add:**

> - Questions to the coach and its answers: 180 days.
> - Push tokens: until you turn notifications off, sign out or delete your account.
> - Store purchases: {period}. When you delete your account, we keep the purchase number without your name, so that the same purchase cannot be used twice.
> - Backups: 30 days.

**Correct** the line "Payment records": add "Purchases in an app are kept by Apple or Google."

Source: step `store_purchases_release` in `apps/web/lib/services/account-deletion.ts` removes the link to the member and keeps the row. No period is set in the code; choose one. Backups: 30 days, as `/delete-account` says.

### 1.7 New line about age, in "What we collect" or "Your rights"

> ReplayChess is not made for children. You must be at least 16 years old {or the age you decide, C2}. If you learn that a younger child has an account, write to us and we will delete it.

The number depends on conflict C2 and must be the same in the Terms and in both stores.

## 2. What must change in code with it

These are notes for the builders, nothing was changed.

| Where | What |
|---|---|
| `apps/web/content/legal/legal.test.ts` | It forbids the names of AI companies, OpenRouter among them, in every legal text, and expects "An AI model provider" and a fixed list of section titles. Allow the names in the privacy document and add the new section |
| `PRIVACY_PROCESSORS` in `privacy.ts` | The rows of 1.4 |
| Consent sheet of the coach, all platforms | The same provider name, with a link to the new section |
| `cookies.ts`, consent card | "random id" must agree with 1.3 |
| `content/legal/licenses.ts` | Take the pieces out of `UNKNOWN_SOURCE_MEDIA` after the owner's statement (C6). The new sounds replace the old web sounds only in the apps |
| Date | New "last updated" date, and a short note to members, because uses are added |

## 3. Changes to the Terms

### 3.1 "Your account"

- Now: "You sign in with an email and password or with Google."
- New:

> You sign in with an email and password, with Google or with Apple.

### 3.2 "Memberships and billing"

The section describes only purchases on the website. **Put one sentence in front of the list:**

> These rules are for memberships bought on our website. For memberships bought in an app, see "Memberships bought in the apps".

**Add a part "Memberships bought in the apps":**

> - You buy from Apple or Google. They take the payment, send the receipt and calculate the tax. The price is shown in the store before you confirm.
> - A monthly or yearly membership renews automatically until you cancel it. Cancel at least 24 hours before the end of the period in the settings of your Apple Account or in Google Play. You keep access until the end of the period.
> - If the store offers you a free trial, it tells you how long it lasts and what you pay afterwards. The store decides who can get a trial.
> - Lifetime membership is a single payment. It does not end a subscription that is already running in the store: cancel that yourself.
> - Refunds for purchases in an app are decided by Apple (reportaproblem.apple.com) or by Google Play. Our 15-day guarantee is only for purchases on our website. Your legal rights are not affected.
> - One membership works in the apps and on the website when you sign in with the same account.
> - Deleting your account or the app does not cancel a store subscription.

**In the apps** (conflict C4): show this part and leave out the website list, because it names web prices and the web checkout. If both must stand on one page for legal reasons, replace the list inside the app by: "Memberships bought on our website follow the billing rules shown at the time of purchase."

### 3.3 "Acceptable use" (an empty owner clause today; needed for Google Play, C9)

> Other people can see your username, photo, bio and notes on shared positions. Do not use them, or the reports, to post
>
> - hate, threats, insults or harassment,
> - sexual content, or anything that harms or exploits children,
> - calls to violence, or praise of it,
> - private information about others, or a false identity,
> - advertising, spam, or links to harmful software,
> - anything that is against the law or takes somebody else's work.
>
> Do not cheat: no chess engine and no help from others in games against people.
>
> You can report and block other players in the app. We look at reports within 24 hours. We can remove content, limit an account or close it. If you think we were wrong, write to hello@playchess.tech.

"Within 24 hours" is a promise. Apple 1.2 asks for "timely responses". If nobody can look every day, write "without delay".

### 3.4 "Content and games"

> The coach's texts are written by an AI model and can be wrong. They are for learning chess, nothing else. You may use them for yourself.

### 3.5 "Ending the agreement"

- Now: "If you have an active membership, cancel it first."
- New:

> If you have an active membership, cancel it first. If you bought it in the App Store or on Google Play, only you can cancel it, in the store.

### 3.6 New section "The apps"

Apple's standard licence covers the app itself. If you want our Terms to replace it one day, Apple demands extra clauses (the minimum terms in its developer agreement). For version 1 add only:

> These Terms also apply to our apps for iPhone, iPad and Android. Apple and Google are not parties to them and are not responsible for the apps or for their content. For the app from the App Store, Apple's standard licence agreement also applies.

## 4. Still empty in the live texts

An app with a bracket or a missing section can be refused (Apple 2.1(a)). The website hides empty owner clauses, so nobody sees the gap; the information is still missing.

- [ ] Legal name and address of the seller (Terms "Who we are", Privacy "Contact")
- [ ] Governing law, liability, suspension
- [ ] Rights under the law of your country, and the authority for complaints
- [ ] How long the trial hashes are kept
- [ ] A person or address in the EU and the UK, if the law asks for one (ask a lawyer)
- [ ] Data transfers outside the EU: one sentence with the legal basis

## 5. The page "Delete Your Account"

`apps/web/content/legal/delete-account.ts` exists on this branch and has what Google asks for: the name of the app, the steps, what is deleted, what is kept, and the note about store subscriptions. It must be published on `www.playchess.tech` before the data safety form is sent. One small addition to "What is kept": "The number of a purchase in an app, without a link to you, so that the same purchase cannot be used twice." The server keeps that row (`store_purchases`, `userId` empty).
