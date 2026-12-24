# App Store Connect: everything ready to paste

Checked on 25 December 2026 against Apple's pages. Every limited field shows its count; the counts were made by a script, not by eye. Text in a grey block goes in as it is.

Related: `compliance-checklist.md` (what must be true before you press Submit), `screenshots.md` (images), `owner-steps.md` (how to get to each screen).

Three things must be decided or fixed before this file can be used as written. They are marked **[decide]** below and explained in "Conflicts" of `compliance-checklist.md`: the age (C2), analytics without consent (C1) and the origin of the piece images (C6).

## 1. App record

| Field | Value | Where |
|---|---|---|
| Platform | iOS (the one build serves iPhone and iPad) | Apps → + → New App |
| Primary language | English (U.K.) | same |
| Bundle ID | `tech.playchess.app` | same. Cannot be changed after the first upload |
| SKU | `replaychess-ios` | same. Never shown to anyone |
| User access | Full Access | same |
| Category, primary | Games, with subcategories **Board** and **Strategy** | App → General → App Information |
| Category, secondary | Education | same |
| Copyright | `2026 [legal name of the seller, exactly as on the developer account]` | version page. Apple adds the © sign |
| Content rights | "Yes, it contains, shows or accesses third-party content, and I have the necessary rights" | App Information → Content Rights. Reasons in section 9 |
| Licence agreement | Keep Apple's standard one. Our own Terms are linked in the description | App Information → License Agreement |
| Price | Free | Pricing and Availability |
| Availability | All countries except China mainland | see the note below |
| Privacy Policy URL | `https://www.playchess.tech/privacy` | App Privacy |
| User Privacy Choices URL (optional) | `https://www.playchess.tech/delete-account` | App Privacy |
| Support URL | `https://www.playchess.tech/help` | version page |
| Marketing URL | `https://www.playchess.tech` | version page |
| Version | `1.0.0` (from `apps/ios/Config/Base.xcconfig`) | version page |

**Why Games and not Education.** The app has live games, bots and arena tournaments, and that is where people look for chess. Guideline 2.3.5: "Select the most appropriate category for your app". Education as the second category covers the coaching. A price of this choice: apps in Games "will display an additional regional rating" in the Republic of Korea (Apple, Age ratings values and definitions).

**China mainland.** Leave it out for version 1. Games there need a government licence number, and the app sends text to an AI service. This is general knowledge, not something I read on an Apple page today.

Always use the `www` address. The bare domain redirects (ruling R15, R23).

## 2. Names and short text

Limits: App Store Connect Help, App information and Platform version information (developer.apple.com/help/app-store-connect/reference/app-information/).

**App name** (24 of 30 characters)

```text
ReplayChess: Chess Coach
```

If the name is taken, use `ReplayChess` (11 of 30), then `ReplayChess Coach` (17 of 30). The name under the icon stays "ReplayChess" (`CFBundleDisplayName`).

**Subtitle** (25 of 30 characters)

```text
Learn From Your Own Games
```

**Promotional text** (156 of 170 characters). Can be changed at any time without a review.

```text
See the two or three moments that decided each game, in plain words. Then practise your own mistakes as puzzles until the right move comes without thinking.
```

**Keywords** (98 of 100 bytes). No spaces after commas. No word of the name or subtitle, no name of another app or company.

```text
puzzle,analysis,review,blunder,opening,endgame,tactics,train,board,strategy,tournament,bot,mistake
```

## 3. Description

**Description** (2,551 of 4,000 characters). No prices, on purpose: guideline 2.3.7 keeps prices out of metadata, and prices differ by country.

```text
Your own games are the best teacher.

ReplayChess is a chess coach for players who want to stop losing the same way twice. It analyses your games, finds the mistakes you keep making, explains them in plain words and turns them into puzzles you practise.

Reviews that get to the point
Bring in the games you play on other chess sites, or play here. Each review goes to the two or three moments that decided the game: what you played, what was better and why.

Mistakes that come back until you solve them
Every mistake goes into your Mistake Bank as a puzzle. It returns on a schedule, and it leaves when you get it right without thinking.

The pattern behind the mistakes
Your Weakness Profile shows what goes wrong again and again, from loose pieces to rushed endgames, with a drill for each one.

A coach you can ask
Ask why a move was wrong, what you missed or what to look for next time. The coach uses an AI model. The app asks for your permission before anything is sent, and you can report any answer.

A short plan for each day
Home shows what is worth doing today: a game to review, a few mistakes that are due, a set of puzzles. Most days it takes a few minutes.

Play
Play a bot at your level, invite a friend with a link, find an opponent online or join an arena tournament.

Learn from famous games
Step into positions from famous games, play them out yourself, and look up any opening in the catalogue.

Made for iPhone and iPad
Light and dark appearance, four board colours, haptics, VoiceOver labels and larger text. No ads and no tracking.

What is free, and what needs the Coaching membership
Without an account you can browse the legends, the openings and the tournaments. With a free account you can also play bots on your device. Reviews, the Mistake Bank, the Weakness Profile, puzzles, the coach, online games and joining tournaments need the Coaching membership. You can buy Coaching as a monthly subscription, as a yearly subscription or once for lifetime access.

About the subscriptions
- Payment is charged to your Apple Account when you confirm the purchase. If a free trial is offered to you, payment is charged when the trial ends.
- The subscription renews automatically unless you cancel at least 24 hours before the end of the current period.
- You can manage or cancel it in the settings of your Apple Account at any time.
- Lifetime access is a single payment and does not renew.

Terms of Service: https://www.playchess.tech/terms
Privacy Policy: https://www.playchess.tech/privacy
Questions: hello@playchess.tech
```

Before pasting, check these sentences against the final build, because the text must be true on the day: "four board colours" (`BOARD_THEMES` in `packages/contracts/src/http/preferences.plain.ts` has four), "VoiceOver labels", and "find an opponent online" and "join an arena tournament" (both need the production flags on).

**What's New** (87 of 4,000 characters). Apple does not ask for it on the first version. For 1.0.1 and later:

```text
Fixes and small improvements. If something is not right, write to hello@playchess.tech.
```

## 4. Age rating **[decide: C2]**

Path: Apps → ReplayChess → General → App Information → Age Ratings → Set Up Age Ratings. Definitions: developer.apple.com/help/app-store-connect/reference/app-information/age-ratings-values-and-definitions/.

| Question | Answer | Reason |
|---|---|---|
| Parental Controls | No | none in the app |
| Age Assurance | **Yes, only if** the build calls the Declared Age Range API; otherwise No | see C3 |
| Unrestricted Web Access | No | web views open our own domain only. An unlimited browser would mean 16+ |
| User-Generated Content | **Yes** | usernames, photos, bios and notes on shared positions are visible to others. Tournaments are made by us |
| Social Media | No | there is no feed and nothing that spreads posts |
| Messaging and Chat | No | players cannot write to each other. The coach is not a person |
| Shared Location (new) | No | never asked for, never shown. A country flag on a profile is chosen by the player |
| Advertising | No | none |
| Profanity or Crude Humour | None | names and bios are filtered |
| Horror/Fear, Alcohol/Tobacco/Drugs | None | |
| Dating and Relationships (new) | No | |
| Medical or Treatment Information, Health or Wellness Topics | None, No | |
| Mature or Suggestive Themes, Sexual Content, Graphic Sexual Content | None | |
| Cartoon or Fantasy Violence, Realistic Violence, Graphic Violence, Guns or Other Weapons | None | taking a chess piece is not violence. The crossed swords in the logo are a brand mark |
| Gambling | No | |
| Simulated Gambling | None | |
| Contests | **Frequent** | Apple: "Events that allow users to compete with one another for rankings, rewards, or the achievement of personal goals". Rated games and arenas are exactly that |
| Loot Boxes | No | |

Calculated result: **13+** (frequent contests). Then set **Override to Higher Age Rating: 16+**, because our Terms ask for 16 (`apps/web/content/legal/terms.ts`, "at least 16 years old") and Apple says: "If your app has a EULA with minimum age requirements that exceed the rating that Apple calculated, you must override to a rating that adheres to the requirements."

The two new questions (Shared Location, Dating and Relationships) are due for every app by 12 January 2027 (developer.apple.com/news/?id=yxkh08us).

Age Suitability URL (optional): leave empty.

## 5. App Privacy ("nutrition label")

Path: App → App Privacy → Get Started. First question "Do you or your third-party partners collect data from this app?": **Yes**.

"Linked" means tied to the person's account. **Tracking: No** for every row: no advertising SDK, no advertising identifier, no data broker. So the app shows no tracking prompt.

The table describes the back end **as it is today**. The last column says what changes if conflict C1 is fixed.

| Data type | Collect | Linked | Purposes to tick | Proof in the code | Note |
|---|---|---|---|---|---|
| Name | yes | yes | App Functionality | `packages/db/prisma/schema.prisma:19` (`User.name`, `displayName`), `apps/web/lib/auth/provision-user.ts` | |
| Email Address | yes | yes | App Functionality | `schema.prisma:24`; Clerk | sign-in, receipts of actions, support |
| Phone Number, Physical Address, Other Contact Info | no | | | no field exists | Clerk's own manifest lists a phone number, but we never ask for one |
| Health, Fitness | no | | | | |
| Payment Info | no | | | paid through Apple. Apple: not collected when entered outside the app | |
| Credit Info, Other Financial Info | no | | | | |
| Precise Location | no | | | no location permission | |
| Coarse Location | **yes** | yes | App Functionality | Clerk keeps the place of a sign-in from the IP address; `schema.prisma:2340` (country of a consent record) | security only. The app never asks for location |
| Sensitive Info, Contacts | no | | | | |
| Emails or Text Messages | no | | | there are no messages between people | |
| Photos or Videos | yes | yes | App Functionality | `apps/web/app/api/me/avatar/upload-url/route.ts` | the avatar only, if the person adds one |
| Audio Data | no | | | no microphone permission | |
| Gameplay Content | yes | yes | App Functionality, Product Personalization | `schema.prisma:193` (`Game`), `:899` (`GameAnalysis`), `:1778` (`TrainingSession`), `:1397` (`LinkedAccount`) | includes games and ratings of linked chess accounts |
| Customer Support | yes | yes | App Functionality | `schema.prisma:2364` (`SupportRequest`) | kept 180 days |
| Other User Content | yes | yes | App Functionality | `schema.prisma:2012` (`CoachMessage`), `:159` (`bio`), `:1890` (`Report`) | coach questions, bio, notes on shared positions |
| Browsing History | no | | | | |
| Search History | yes | yes | App Functionality | `apps/web/app/api/me/search/route.ts`, `apps/web/app/api/search/route.ts` | we do not store searches, but the words are in the request address and the host keeps request logs. Drop this row if the logs turn out not to hold them |
| User ID | yes | yes | App Functionality, Analytics | `User.referenceId`; `apps/web/lib/analytics/identify.ts:25` | username and account reference |
| Device ID | yes | yes | App Functionality | `schema.prisma:2487` (`PushSubscription.endpoint`, `deviceId`) | the push token and an install id made by the app |
| Purchase History | yes | yes | App Functionality | `schema.prisma:2575` (`StorePurchase`) | |
| Product Interaction | yes | **yes** | Analytics | app: `Telemetry.swift` calls `PostHogSDK.shared.identify(ref)` once the person allows analytics. Server: `packages/analytics/src/consent-exempt.ts` sends events with the account reference and without asking (C1) | stays "linked" after C1 is fixed, but then only with permission |
| Advertising Data, Other Usage Data | no | | | | |
| Crash Data | yes | no | App Functionality | `apps/ios/ReplayChess/Services/Telemetry.swift`: Sentry runs "without a name, an email or an id of the person", `sendDefaultPii = false` | becomes "linked" the day somebody calls `setUser` |
| Performance Data | no | | | `Telemetry.swift`: `tracesSampleRate = 0` | declare it if tracing is switched on |
| Other Diagnostic Data | no | | | | |
| Environment Scanning, Hands, Head, Other Data | no | | | | |

Do not claim Apple's "optional disclosure" exception for any row: it needs data that is not linked to the person.

**Error replay.** `Telemetry.swift` starts Sentry's replay (text and pictures masked) when the person allows it. It adds no new row: it belongs to Product Interaction and Crash Data. But guideline 2.5.14 asks for consent "and … a clear visual and/or audible indication when recording, logging, or otherwise making a record of user activity", and nothing in the app shows that it records. My advice: leave replay out of version 1.

### 5.1 `PrivacyInfo.xcprivacy` must say the same

`apps/ios/ReplayChess/Resources/PrivacyInfo.xcprivacy` appeared during the night of 25 December. I compared it with the table above. `NSPrivacyTracking` false and the two API reasons (`CA92.1` user defaults, `35F9.1` boot time) are right. These entries differ:

| Entry | In the file now | Needed |
|---|---|---|
| `…ProductInteraction` | not linked | **linked**, because the code calls `identify` with the account reference |
| `…UserID` | App Functionality | add Analytics |
| `…GameplayContent` | App Functionality | add Product Personalization (weakness profile, daily plan) |
| `…CustomerSupport` | missing | add: linked, App Functionality (contact form, `SupportRequest`) |
| `…CoarseLocation` | missing | add: linked, App Functionality (place of a sign-in, kept by Clerk) |
| `…SearchHistory` | missing | add: linked, App Functionality, or remove the row above once the logs are checked |

Add an API reason only if the final code uses the API: `C617.1` for dates of files in the app's own container (an image cache may read them), `E174.1` for a check of free disk space. Apple: apps that do not describe their use in the manifest "aren't accepted by App Store Connect" (developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api).

## 6. Purchases

Group and all three products must be submitted **together with version 1.0.0**: the first purchase of each kind goes in with an app version. The Paid Apps agreement must be active first.

Limits: display name 2 to 30, description up to 45, product id up to 100 characters (App Store Connect Help, In-App Purchase information). The page on subscriptions gives no number for names; use the same limits.

**Subscription group.** Reference name `Coaching`. Display name `Coaching` (8 of 30). App name shown above it: use the app's name.

| | Monthly | Yearly | Lifetime |
|---|---|---|---|
| Kind | auto-renewable subscription | auto-renewable subscription | non-consumable |
| Reference name | `Coaching Monthly` (16 of 64) | `Coaching Yearly` (15 of 64) | `Coaching Lifetime` (17 of 64) |
| Product ID | `tech.playchess.app.coaching.monthly` (35 of 100) | `tech.playchess.app.coaching.yearly` (34 of 100) | `tech.playchess.app.coaching.lifetime` (36 of 100) |
| Back-end setting | `APP_STORE_PRODUCT_ID_MONTHLY` | `APP_STORE_PRODUCT_ID_YEARLY` | `APP_STORE_PRODUCT_ID_LIFETIME` |
| Length | 1 month | 1 year | none |
| Level in the group | 1 | 1 (same level: same content) | not in the group |
| Display name | `Coaching Monthly` (16 of 30) | `Coaching Yearly` (15 of 30) | `Coaching Lifetime` (17 of 30) |
| Description | `Reviews, puzzles and the coach, by the month` (44 of 45) | `Reviews, puzzles and the coach, for a year` (42 of 45) | `Reviews, puzzles and the coach. Pay once.` (41 of 45) |
| Introductory offer | free trial, 1 week, new subscribers, all countries | the same | none |
| Price (US) | 5.00 USD **[decide]** | 50.00 USD **[decide]** | 200.00 USD **[decide]** |
| Family Sharing | off | off | off (it cannot be turned off again once on) |
| Tax category | App Store software | the same | the same |
| Review screenshot | the paywall, 1320 × 2868 | the same | the same |

Product ids can never be reused, so type them once and carefully. They equal the ids in `apps/ios/Config/ReplayChess.storekit`. That file is only for tests in Xcode; its display names are shorter ("Monthly", "Yearly", "Lifetime"). Use the longer ones above in App Store Connect, because the store shows them alone in the subscription list of the Apple Account and in receipts.

**Prices.** The web and the test file say 5, 50 and 200 USD. The same number in all three places avoids questions about a difference. If App Store Connect does not offer the round number, take 4.99, 49.99 and 199.99. I could not see the price list without signing in. With the Small Business rate of 15% you keep 4.25, 42.50 and 170 USD.

**Review note for each product** (332 of 4,000 characters)

```text
Unlocks the Coaching membership: game reviews, the Mistake Bank, puzzles, the Weakness Profile, the coach, online games and tournaments. To see it, sign in with the second account from the review notes, open Settings, then Membership. The two subscriptions differ only in length. Lifetime access is one payment for the same content.
```

**Billing grace period:** Subscriptions → Set Up Billing Grace Period → 16 days, all renewals, production and sandbox. The server keeps access until the end of the grace period (`StorePurchase.currentPeriodEnd`).

**Digital goods questionnaire** (App Information → Digital Goods and Services in Your Apps → Get Started): the app sells digital goods, only with Apple In-App Purchase. For the EU this choice is fixed for 12 months.

## 7. Sign-in details and review notes

App Review Information on the version page:

| Field | Value |
|---|---|
| Sign-in required | Yes |
| User name | **[BLANK: email of reviewer account A, the member]** |
| Password | **[BLANK: password of account A]** |
| Contact first name, last name, phone, email | **[BLANK: owner]** |
| Attachment | a screen recording of 60 to 90 seconds: sign in, review, coach permission, purchase. Optional, but it answers most questions |

How the two accounts must be prepared: `owner-steps.md`, step 24.

**Notes** (2,885 of 4,000 bytes). Replace the two blanks.

```text
ReplayChess is a chess coach. It analyses the games a member plays, shows the moments that decided each game and turns mistakes into puzzles.

ACCOUNTS
A (member, with reviewed games): in the sign-in fields. Password only, no code is sent.
B (no membership, for testing the purchase): [BLANK EMAIL] / [BLANK PASSWORD]

WITHOUT AN ACCOUNT
On the first screen, Legends, Openings and Tournaments open without signing in.

STEPS WITH ACCOUNT A
1. Home shows the plan for today.
2. Review tab: open the first game, then go through its key moments.
3. In that review, open the coach and ask a question. The first time, a sheet says what is sent and to whom (OpenRouter and the AI model provider it selects) and asks for permission. With Not Now nothing is sent and the rest of the app works.
4. Each coach answer has a menu with Report This Answer.
5. Train tab: Mistake Bank, puzzles and the Weakness Profile.
6. Play tab: choose Bot and start a game. The chess engine runs on the device.
7. Tap another player's name to open the profile. Its menu has Report and Block. Blocked players are listed in Settings.
8. Settings, Account, Delete account: type the username, confirm with the password, and the account is deleted at once.

PURCHASE WITH ACCOUNT B
Sign in and choose Not Now on the plan step, or open Settings, Membership. There are three products: Coaching Monthly, Coaching Yearly (both in one group, with a free trial of one week for new subscribers) and Coaching Lifetime (non-consumable). Restore Purchases, Terms and Privacy Policy are on the same screen. A membership bought on our website also works in the app, and the same membership is sold in the app.
Without a membership, account B can play bots on the device, browse legends, openings and tournaments, and use its profile and settings.

CONTENT FROM PEOPLE AND FROM AI
Players cannot send messages to each other. Others can see a username, photo, short bio and short notes on shared positions. Names, bios and notes are filtered. Players and games can be reported, and players can be blocked. We look at reports within 24 hours. Tournaments are created by us. The coach is an AI model that only talks about the chess position. Its answers are checked against the board before they are shown.

GAMES FROM OTHER CHESS SITES
A member can enter a Chess.com username, or approve read-only access on Lichess. We read public games through the public interfaces of those sites. We never ask for their passwords and store no access token. Unlink: Settings, Connected accounts.

PERMISSIONS
Notifications: asked only after the app has explained them, never needed. Profile photo: the system picker. No location, contacts, microphone or tracking.

OTHER
A live game continues on the server when the app is closed, and the app says so before the player leaves. No hidden features. The app has no ads.
Contact: hello@playchess.tech
```

Before pasting, walk the eight steps on the submitted build and correct every label that differs. Remove a sentence whose feature is not in the build. "Within 24 hours" is a promise of the owner: confirm it or write "every working day". Chess.com and Lichess are named here because only Apple's reviewers read this field; they are not named in any public text.

## 8. Export compliance

- `ITSAppUsesNonExemptEncryption` is already `false` in `apps/ios/ReplayChess/Resources/Info.plist`, so App Store Connect asks nothing at upload.
- Why it is right: the app uses HTTPS and secure WebSockets from the system, the Keychain and CryptoKit. In Apple's table the case "Your app uses encryption limited to that within the Apple operating system" needs no documents (developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption).
- It stops being right if somebody links their own crypto library (OpenSSL, libsodium). Then France asks for a declaration.
- US law may want a yearly self-classification report for exempt apps. I did not verify that; ask a lawyer once.

## 9. Content rights

Answer "Yes, and I have the rights". What the app contains, and what backs it:

| Content | Basis | State |
|---|---|---|
| Chess pieces (`packages/native-design/pieces`, from `apps/web/public/chess-icons`) | the owner's own images, by ruling R17 | **open (C6):** our public licences page still says the source is unknown |
| Move and result badges (`apps/web/public/board_icons/svg`) | the owner's own work (R20) | write one line of origin into the repository |
| App icon and logo | the owner's logo, remastered (R21) | same |
| Sounds | original, made for ReplayChess (`packages/native-design/sounds/README.md`) | done |
| 3D art | own | done |
| Fonts: Geist, Geist Mono, Instrument Serif | SIL Open Font Licence 1.1 | licence texts ship in the app |
| Icons: Lucide | ISC, some MIT | credit in the licences screen |
| Chess engine: a fork of Chal | MIT | **open:** `packages/native-engine` has no licence file yet, although `engine/chal.h` points to `../LICENSE`. The MIT licence asks for its notice in every copy |
| Opening names, puzzles | Lichess open databases, CC0 | credited in the licences screen |
| Games of members | read with the member's username or approval | terms of the two sites: C7 |
| Names of historical players, moves of famous games | facts. No portraits exist | do not use a living player's name in store text or screenshots |

## 10. Other questions App Store Connect asks

| Question | Answer |
|---|---|
| Does this app use the Advertising Identifier? | No |
| Game Center | off |
| Made for Kids | No |
| Routing app coverage, app clip, iMessage | none |
| Sign in with Apple server-to-server notification endpoint | leave empty |
| Available on Mac with Apple silicon, Apple Vision Pro | **off** for version 1: nobody has tested it |
| Pre-order | no |
| Release | Manually release this version |
| Phased release | not offered for a first version |
| Trader status (EU) | Yes, trader. Address, phone and email become public: `owner-steps.md`, step 6 |

**Accessibility labels** (optional, App → Accessibility). Claim only what the final test round has proved: VoiceOver, Larger Text, Dark Interface, Differentiate Without Colour Alone, Sufficient Contrast, Reduced Motion. Leave them empty for version 1 if in doubt.
