# What only the owner can do

Short steps in the best order. Menu paths and prices were read on 25 December 2026. "(from experience)" means no page confirmed it.

**Money, all together:** Apple 99 USD a year, Google 25 USD once. Everything else in this list is free at our size.

**Longest waits:** the closed test on Google Play (four to five weeks in total), a company number if you choose a company account (up to some weeks), the bank and tax check at Apple, an answer from Chess.com. Start part A today.

Never paste a key or password into a chat or a file of the repository. Keys go into Vercel, the GitHub secrets, Clerk or your password manager.

## A. Start today

**1. Decide who the seller is.** Takes you ten minutes, decides much.

| | Yourself (individual) | Company |
|---|---|---|
| Name shown in both stores | your legal name. Apple: it "will be displayed as the seller name" | the company's name |
| Needs | ID, bank account | a registered legal entity, a free D-U-N-S number, a website |
| Google closed test with 12 people | **required** | not required |
| Public address | Google shows a verified address for apps that sell; the EU rules make a trader's address, phone and email public | the company's |

Google: "Choose an organization account if you're creating an account for an organization or business—for example, if you're engaged in commercial, industrial, professional, or governmental activities." ([answer 13634885](https://support.google.com/googleplay/android-developer/answer/13634885)). My advice: if a company exists, use it. If not, begin as an individual now. Moving to a company later works in both stores (from experience).

**2. Apple Developer Program.** [developer.apple.com/programs/enroll](https://developer.apple.com/programs/enroll/) → Start Your Enrollment. "99 USD per membership year". Needs an Apple Account with two-factor sign-in and your real name on it. One to two days (from experience); a company takes longer. **Costs money.**

**3. Google Play developer account.** [play.google.com/console/signup](https://play.google.com/console/signup). "US$25 one-time registration fee", credit or debit card, no prepaid card. Use replaychess007@gmail.com, so that Firebase and Google Cloud sit in the same account. ID check: some days. **Costs money.**
   - Then install the Play Console app on a **real Android phone** (Android 10 or newer, not rooted), sign in, and do the device check. An emulator does not count.

**4. Invite 20 testers with Android phones.** Collect the Google address of each phone. Only for a personal account, but nothing can go public before 12 of them have stayed 14 days in a row. Plan and ready message: `play-store.md`, section 9.

**5. Renew playchess.tech.** hPanel of Hostinger → Domains → playchess.tech → turn on Auto-renewal, or renew by hand. It expires on **2 February 2027**, in the middle of the review and test weeks. Without it sign-in, links and the API stop. **Costs money**, price shown in hPanel.

**6. Contracts at Apple.** As soon as step 2 is approved. App Store Connect → Business:
   1. Agreements → Paid Apps → accept. Until it is active, purchases do not even work in the sandbox.
   2. Bank account, then the tax forms (W-8BEN or W-8BEN-E outside the US).
   3. Agreements tab → scroll to Compliance → Digital Services Act → Complete Compliance Requirements → declare **trader**. Apple counts In-App Purchases as a sign of a trader; you judge it yourself. Address or P.O. box, phone and email become public in the EU. Get a P.O. box and a second number now if you do not want your own there.
   4. [Small Business Program](https://developer.apple.com/app-store/small-business-program/) → enrol. The commission falls from 30% to 15% while your yearly proceeds stay under 1 million USD. Free. Enrol before the first sale: the lower rate starts 15 days after the end of the month of approval.

**7. Payments at Google.** Play Console → Settings → Payments profile → create, with bank account and tax details. Then look for the 15% service fee tier for the first million USD and enrol (the page is in the console, I could not see it). Subscriptions cost 15% or less in any case. Free.

**8. Ask Chess.com.** Send their developer support one short question: may a paid coaching app read a member's public games by username through the published data API? Keep the answer; Apple can ask for it (conflict C7).

**9. Decide these.** Each one blocks a form.

| Decision | My advice |
|---|---|
| Lowest age (C2) | 16 |
| Prices in the stores | the same as the web: 5, 50, 200 USD; other countries: let the store calculate |
| App name | `ReplayChess: Chess Coach` |
| Origin of the pieces, badges and logo (C6) | one written sentence, for the licences page |
| Texts for Privacy and Terms | approve `privacy-and-terms-draft.md` and fill in the legal name and address |
| Who reads reports every day | you, once a day |

## B. Apple

**10. Identifier.** [developer.apple.com/account](https://developer.apple.com/account) → Certificates, Identifiers & Profiles → Identifiers → + → App IDs → App → Continue.
   - Description `ReplayChess`. Bundle ID: Explicit, `tech.playchess.app`.
   - Capabilities: **Associated Domains**, **Push Notifications**, **Sign in with Apple** (enable as primary App ID), **Time Sensitive Notifications** (leave out if C12 is settled that way). In-App Purchase is already on.
   - Register. Write down the **Team ID** (10 characters, top right, "Membership details").
   - Give the builders the Team ID. It goes into `apps/ios/Config/Local.xcconfig` as `DEVELOPMENT_TEAM`.

**11. Push key.** Keys → + → name `ReplayChess APNs` → tick Apple Push Notifications service (APNs) → Configure → environment **Sandbox & Production**, type **Team Scoped** → Register → Download. The `.p8` file can be downloaded **once**. Note the Key ID.

**12. Key for Sign in with Apple.** Keys → + → name `ReplayChess Sign In` → tick Sign in with Apple → Configure → App ID `tech.playchess.app` → Register → Download once. The server uses it to cancel Apple's permission when an account is deleted.

**13. Mail to hidden addresses.** Services → Sign in with Apple for Email Communication → Configure → + → domain `playchess.tech` and the exact sender address of our mails (Resend), also Clerk's sender. Without it people with "Hide My Email" get no mail.

**14. App record.** App Store Connect → Apps → + → New App: iOS, name, English (U.K.), `tech.playchess.app`, SKU `replaychess-ios`. Then App Information → note the numeric **Apple ID**. If the name is taken, use the second choice in `app-store.md`.

**15. Products.** App → Subscriptions → + group `Coaching` → two subscriptions; In-App Purchases → + → Non-Consumable. All ids, names, texts and prices: `app-store.md`, section 6. For each subscription also: Subscription Prices → View all Subscription pricing → Set up Introductory Offer → all countries, no end date, **Free**, **1 week**.

**16. Server messages and keys for purchases.**
   - App Information → App Store Server Notifications:
     - Production: `https://www.playchess.tech/api/webhook/app-store`, Version 2
     - Sandbox: `https://replay-chess-dev-replaychess007-1069.vercel.app/api/webhook/app-store`, Version 2 for the time of building. **Before submission change it to the production address**, because Apple's reviewers buy in the sandbox against production.
   - Users and Access → Integrations → In-App Purchase → Generate In-App Purchase Key. Download once. Note Key ID and Issuer ID.
   - Users and Access → Sandbox → + : two test accounts with addresses that were never an Apple Account.

## C. Google

**17. Firebase.** [console.firebase.google.com](https://console.firebase.google.com) → Create a project `replaychess`, Google Analytics **off** → Add app → Android → package `tech.playchess.app` → download `google-services.json` → into `apps/android/app/`. It holds no secret, but keep it out of a public repository. No iOS app is needed: iPhones get their pushes straight from Apple. Free: Cloud Messaging has no charge on the Spark plan.
   - Google Cloud console, same project → IAM & Admin → Service Accounts → Create `replaychess-push`, role **Firebase Cloud Messaging API Admin** → Keys → Add key → JSON.

**18. Upload key and first upload.**
   1. Make the key once, on your computer, and keep file and password in your password manager:
      `keytool -genkeypair -v -keystore replaychess-upload.jks -alias upload -keyalg RSA -keysize 4096 -validity 10000`
   2. Create `signing.properties` in `apps/android` with `storeFile`, `storePassword`, `keyAlias`, `keyPassword`. **Git does not ignore this file today**, nor `*.jks`, `google-services.json` and `*.p8`: ask the builders to add all four to the ignore list before you create them. (Checked with `git check-ignore` on 25 December. The build file also points to `signing.properties.example`, which does not exist.)
   3. Play Console → Create app: `ReplayChess: Chess Coach`, English (United Kingdom), Game, Free.
   4. Test and release → Testing → Internal testing → Create new release → upload the `.aab`. Only after this do products and billing work.
   5. Protected with Play → Play Store distribution → Go to Play app signing: copy **SHA-1 and SHA-256** of the app signing key **and** of the upload key.

**19. Google sign-in.** Google Cloud console, project of step 17 → APIs & Services:
   1. OAuth consent screen: name ReplayChess, support address `hello@playchess.tech`, domain `playchess.tech`, privacy and terms addresses → Publish app.
   2. Credentials → Create Credentials → OAuth client ID → **Web application** `ReplayChess Web`. Redirect address: the one Clerk shows in step 22.
   3. The same → **Android**, package `tech.playchess.app`, SHA-1 of the Play signing key. Again for the upload key, again for the debug key of the build machine.
   - If a Google login already works on the website with an existing client, use that project instead of a new one. Otherwise people may land in new accounts.

**20. Products and server access.**
   1. Monetize with Play → Products → Subscriptions, and One-time products: everything from `play-store.md`, section 8.
   2. Google Cloud → enable **Google Play Android Developer API** → Service Accounts → Create `replaychess-play` → JSON key.
   3. Play Console → Users and permissions → Invite new users → address of that service account → app ReplayChess → "View financial data, orders, and cancellation survey responses" and "Manage orders and subscriptions". It can take a day until it works (from experience).

**21. Purchase messages.** Google Cloud → Pub/Sub:
   1. Topics → Create `play-billing`. Permissions → add `google-play-developer-notifications@system.gserviceaccount.com` as **Pub/Sub Publisher**.
   2. Service account `replaychess-pubsub`, no roles.
   3. Subscriptions → Create, on that topic: **Push**, address `https://www.playchess.tech/api/webhook/google-play`, Enable authentication with `replaychess-pubsub`, audience the same address.
   4. Play Console → Monetize with Play → Monetization setup → Real-time developer notifications: `projects/{project id}/topics/play-billing`, "Subscriptions, voided purchases, and all one-time products" → Send test notification → Save.
   - The first 10 GiB a month are free; we use a tiny part.

## D. Clerk

**22. Production instance.** [dashboard.clerk.com](https://dashboard.clerk.com) → ReplayChess → **Production** (top of the page). Then the same on Development, if not done there.
   1. Configure → Native applications → **Enable Native API**. It is off in production today; without it no app can sign in.
   2. Add iOS app: App ID Prefix = Team ID, Bundle ID `tech.playchess.app`.
   3. Add Android app: package `tech.playchess.app`, all SHA-256 values of step 18.
   4. SSO connections → Add connection → For all users → **Apple** → enable for sign-up and sign-in. The native way needs no further Apple keys here.
   5. SSO connections → Google → Use custom credentials → Client ID and secret of the web client (step 19).
   6. Only Development: Password → minimum length **8** instead of 15.

## E. Server values

**23. Hand these to the server.** Vercel project `replay-chess` → Settings → Environment Variables → Production. Test values go to `replay-chess-dev`. The worker reads its own values from the GitHub secret `WORKER_ENV_FILE` (dev: `WORKER_DEV_ENV_FILE`).

| Name | Value | From step |
|---|---|---|
| `NATIVE_APP_IDS` | `tech.playchess.app` | |
| `IOS_APP_ID` | `<Team ID>.tech.playchess.app` | 10 |
| `IOS_APP_STORE_ID`, `APP_STORE_APPLE_ID` | the numeric Apple ID | 14 |
| `ANDROID_PACKAGE`, `GOOGLE_PLAY_PACKAGE_NAME`, `APP_STORE_BUNDLE_ID`, `APPLE_SIGNIN_CLIENT_ID` | `tech.playchess.app` | |
| `ANDROID_CERT_SHA256` | both SHA-256 values, with a comma between | 18 |
| `APP_STORE_PRODUCT_ID_MONTHLY`, `_YEARLY`, `_LIFETIME` | `tech.playchess.app.coaching.monthly`, `.yearly`, `.lifetime` (each in full) | 15 |
| `APP_STORE_ISSUER_ID`, `APP_STORE_KEY_ID`, `APP_STORE_PRIVATE_KEY` | purchase key: all three or none | 16 |
| `APPLE_SIGNIN_TEAM_ID`, `_KEY_ID`, `_PRIVATE_KEY` | sign-in key | 12 |
| `GOOGLE_PLAY_PRODUCT_ID_MONTHLY`, `_YEARLY`, `_LIFETIME` | `coaching:monthly`, `coaching:yearly`, `coaching_lifetime` | 20 |
| `GOOGLE_PLAY_SERVICE_ACCOUNT` | the JSON of `replaychess-play` | 20 |
| `GOOGLE_PLAY_PUBSUB_AUDIENCE` | `https://www.playchess.tech/api/webhook/google-play` | 21 |
| `GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT` | the address of `replaychess-pubsub` | 21 |
| `COACH_AI_PERMISSION` (web **and** worker) | `everyone` (C5) | |
| `IAP_SANDBOX_USER_REFS` | account references of reviewer accounts A and B and of your testers | 24 |
| Worker: `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY` | push key | 11 |
| Worker: `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY` | from the JSON of `replaychess-push` | 17 |
| `BILLING_STORE_PURCHASES` | `on`, **as the last one** | |

All names are in `ops/env/manifest.ts`, so the environment check knows them. The purchase and Apple sign-in names are read by `apps/web/lib/billing/stores/config.ts`. The daily task writes one log line that names what is missing.

Two checks in a browser: `https://www.playchess.tech/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json` must show your Team ID and fingerprints.

## F. Test, then submit

**24. Reviewer accounts** on **production**.

| | A | B |
|---|---|---|
| Purpose | see everything | test the purchase and the deletion |
| Address | one that you own, not your own private one | another one |
| Clerk → user → Settings → User permissions | **App review account** on | the same |
| Onboarding | finished | finished, "Not Now" at the plan |
| Membership | given by hand on the server, no store purchase | none |
| Content | at least five reviewed games, mistakes due, coach not yet allowed | none |
| In `IAP_SANDBOX_USER_REFS` | yes | yes |

Prepare a third one like B, because a reviewer may really delete it. Put addresses and passwords into both consoles only.

**25. TestFlight.** Builders upload the build. App Store Connect → TestFlight → internal group (up to 100 people of your team, no review). For friends an external group; its first build is reviewed by Apple. A build lives 90 days.

**26. Play closed test.** Add all testers under Settings → License testing first, so that nobody pays. Then `play-store.md`, section 9. **Day 1 counts only when 12 people have joined.**

**27. Acceptance round** with `compliance-checklist.md` on real devices. Every "Blocks" at the top must be settled.

**28. Send to Apple.** Fill in the texts of `app-store.md`, upload the pictures, choose the build, and **tick the group and the lifetime product on the version page**. Answer the two new age questions. "Manually release this version" → Add for Review → Submit. Apple says most submissions are reviewed within a day or two (from experience).

**29. Ask Google for production access** on day 15 or later. "Review usually takes seven days or less." Then Production → Create release → the same bundle.

**30. Release both on the same day.** Look at crash reports, reports about people, and purchase messages every day of the first week.

## What waits for what

| You need | Before |
|---|---|
| 2 | 6, 10 to 16, 25, 28 |
| 3 | 7, 18, 20, 21, 26 |
| Team ID (10) and fingerprints (18) | links into the app, Clerk (22) |
| Paid Apps active (6) | any test purchase on an iPhone |
| Website changes in production | 24, 25 and everything after: the delete page, the purchase routes, the link files and the consent are only on a branch today |
