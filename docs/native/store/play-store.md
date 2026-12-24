# Google Play Console: everything ready to paste

Checked on 25 December 2026 against Google's help pages. Counts were made by a script. Text in a grey block goes in as it is. Marks **[decide]** and the numbers C1 to C15 refer to "Conflicts" in `compliance-checklist.md`.

Two things I could not see without an account: the exact words of the content rating questionnaire, and the current tag list. Those sections say what to answer, not the wording of the question.

## 1. App record

| Field | Value | Where |
|---|---|---|
| App name | see section 2 | Home → Create app |
| Default language | English (United Kingdom), en-GB | same |
| App or game | **Game** | same |
| Free or paid | Free (paid can become free, never the other way round) | same |
| Package name | `tech.playchess.app` | comes from the first upload, permanent |
| Category | **Board** | Grow users → Store presence → Store settings |
| Tags (at most 5) | Board, Chess, Strategy, Puzzle, Educational. Pick the nearest ones in the list and leave out what is not there | Store settings → Manage tags |
| Contact email | `hello@playchess.tech` | Store settings → Store listing contact details |
| Website | `https://www.playchess.tech` | same |
| Phone | leave empty here. The developer account needs one of its own | same |
| External marketing | on | Store settings |
| Countries | all that the console offers | Production → Countries/regions |
| Google Play Games on PC | **opt out** for version 1: "Free-to-install applications categorized as games will appear on both Google Play and Google Play Games on PC by default" (answer 9859673), and nobody has tested it there | the form factors page of the release section |

**Why Game.** Same reason as on iOS: live games, bots, arenas. It also gives more room in the February 2027 memory and code-size rules (games: DEX over 50 MB; apps: over 10 MB). Google warns against choosing a category for that reason, so the reason must stay the content.

## 2. Store listing

Limits: 30, 80 and 4,000 characters (answer 9859152). Path: Grow users → Store presence → Main store listing.

**App name** (24 of 30 characters)

```text
ReplayChess: Chess Coach
```

**Short description** (77 of 80 characters). No full stop at the end of a single sentence, no call to action, no "best", "new" or "free" (answer 9866151).

```text
Learn from your own chess games: clear reviews and puzzles from your mistakes
```

**Full description** (2,618 of 4,000 characters)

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

Made for phones and tablets
Light and dark appearance, four board colours, haptics, TalkBack labels and larger text. No ads.

What is free, and what needs the Coaching membership
Without an account you can browse the legends, the openings and the tournaments. With a free account you can also play bots on your device. Reviews, the Mistake Bank, the Weakness Profile, puzzles, the coach, online games and joining tournaments need the Coaching membership, which is a paid purchase. You can buy Coaching as a monthly subscription, as a yearly subscription or once for lifetime access.

About the subscriptions
- Your Google Play account is charged when you confirm the purchase. If a free trial is offered to you, it is charged when the trial ends.
- The subscription renews automatically until you cancel it.
- You can cancel at any time in Google Play under Payments and subscriptions. You keep access until the end of the period you paid for.
- Lifetime access is a single payment and does not renew.

Terms of Service: https://www.playchess.tech/terms
Privacy Policy: https://www.playchess.tech/privacy
Delete your account: https://www.playchess.tech/delete-account
Questions: hello@playchess.tech
```

**Release notes** (133 of 500 characters) for the first production release. The limit of 500 is from general knowledge; the console enforces it.

```text
The first version of ReplayChess for Android: game reviews, the Mistake Bank, puzzles, the coach, bots, online games and tournaments.
```

**Graphics**

| Asset | Specification (answer 9866151) | Content |
|---|---|---|
| App icon | 512 × 512, 32-bit PNG with alpha | the remastered logo (R21), full square, no rounding, no shadow, no text |
| Feature graphic | 1024 × 500, JPEG or 24-bit PNG, no alpha. **Required** | one 3D board scene of ours, calm, focal point in the middle, nothing important near the edges, no device frame, no price, no "new" |
| Phone, 7" and 10" screenshots | see `screenshots.md` | |
| Alt text | up to 140 characters each | in `screenshots.md` |
| Video | none for version 1 | |

## 3. App content declarations

Path: Monitor and improve → Policy and programs → App content. Order matters: privacy policy, ads and sign-in details first, because the target audience form asks for them.

| Declaration | Answer |
|---|---|
| Privacy policy | `https://www.playchess.tech/privacy` (must open "worldwide without geographical restrictions, geofencing, or login requirements", answer 9859455) |
| Ads | **No, my app does not contain ads** |
| Sign-in details | section 4 |
| Content rating | section 5 |
| Target audience and content | section 6 |
| Data safety | section 7 |
| Government app | No |
| Financial features | My app doesn't provide any financial features |
| Health | My app does not have health features |
| News app | No |
| Advertising ID | **No**, the app does not use it. Check the merged manifest: it must not contain `com.google.android.gms.permission.AD_ID` |
| Foreground service permissions | must not appear. If the console asks, a library added one: remove it from the manifest |
| Full-screen intent, exact alarms, photo and video permissions | must not appear either. The avatar uses the system photo picker |

The names of the last seven forms are from general knowledge; I could not open the console.

## 4. Sign-in details

Google's rules (answer 15748846): the details must be "accessible at all times, reusable, and valid regardless of user location", in English, without a code. Click "+ Add new instructions" twice.

**Entry 1**

| Field | Value |
|---|---|
| Instruction name | `Member account` |
| Username | **[BLANK: email of reviewer account A]** |
| Password | **[BLANK]** |

**Any other instructions, entry 1** (303 of 500 characters). Limit from general knowledge.

```text
Tap Sign In, then enter the email and password. No code is sent to this account. It has the Coaching membership, so every screen is open: Home, Play, Train, Learn and Review. Legends, openings and tournaments also open without an account. To delete an account: avatar, Settings, Account, Delete account.
```

**Entry 2**

| Field | Value |
|---|---|
| Instruction name | `Account without a membership, to test the purchase` |
| Username | **[BLANK: email of reviewer account B]** |
| Password | **[BLANK]** |

**Any other instructions, entry 2** (288 of 500 characters)

```text
Sign in with the email and password. On the plan step choose Not Now, or open the avatar, Settings, Membership to see the plans. Without a membership this account plays bots on the device and browses legends, openings and tournaments. A free trial can be started with Google Play billing.
```

## 5. Content rating (IARC)

Path: App content → Content ratings → Start questionnaire. Email: `hello@playchess.tech` (it goes to the rating authorities). Category: **Game**.

| Subject of the question | Answer | Reason |
|---|---|---|
| Violence, blood, fear | No | capturing a chess piece is not depicted violence |
| Sexual content, nudity | No | |
| Offensive language | No | names and bios are filtered |
| Drugs, alcohol, tobacco | No | |
| Gambling, simulated gambling, loot boxes, cash prizes | No | tournaments have no prizes and no stakes |
| Users can interact or exchange content | **Yes** | opponents see each other's username, photo and bio |
| Voice, text or image chat between users | No | players cannot write to each other |
| Shares the user's current location with others | No | |
| Digital goods can be bought | **Yes** | subscriptions and lifetime access. No random items |
| Web browser or search engine | No | |
| User content is moderated, can be reported, users can be blocked | Yes, all | |

Expected result: the lowest classes (for example PEGI 3, ESRB Everyone) with the notes "Users Interact" and "In-App Purchases". Google: the questionnaire "considers only the app's content and not ads, any additional user agreements, or privacy practices" (announcement of 10 July 2025), so our age limit of 16 does not change these answers. It belongs in the next section.

## 6. Target audience **[decide: C2]**

| Question | Answer |
|---|---|
| Target age groups | **16-17** and **18 and over** only |
| Could the store listing unintentionally appeal to children? | No |
| Ads | none |
| "Restrict Minor Access" | only possible when 18 and over is the single group: leave off |

Reason: our Terms ask for 16, or a guardian's consent. Choosing 13-15 would contradict them. Any group under 13 brings the Families policy.

## 7. Data safety form

Path: App content → Data safety. Google (answer 10787469): "Collect" means leaving the device; pseudonymous data counts; data handed to a service provider that works for us is **not** "sharing". All our processors are service providers, so **Shared is No in every row**.

**Overview questions**

| Question | Answer |
|---|---|
| Does your app collect or share any of the required user data types? | **Yes** |
| Is all of the user data collected by your app encrypted in transit? | **Yes** (`apps/android/app/src/main/res/xml/network_security_config.xml` forbids cleartext traffic) |
| Which account creation methods does your app support? | username and password; OAuth (Google) |
| Do you provide a way for users to request that their account is deleted? | **Yes**: `https://www.playchess.tech/delete-account` |
| Do you provide a way to request that some data is deleted, without deleting the account? | **Yes**: the same address, section "Delete some data only" |
| Independent security review | No |
| UPI badge | No |
| Families badge | not offered |

**Data types.** "Eph." is "processed ephemerally".

| Type | Collected | Eph. | Required or optional | Purposes to tick | What it is, and proof |
|---|---|---|---|---|---|
| Approximate location | **Yes** | No | Required | Fraud prevention, security, and compliance; Account management | place of a sign-in taken from the IP address by Clerk; country of a consent record (`schema.prisma:2340`). Google: location inferred "via IP address" must be disclosed |
| Precise location | No | | | | |
| Name | Yes | No | Required | App functionality; Account management | `User.name`, `displayName` |
| Email address | Yes | No | Required | App functionality; Account management; Fraud prevention, security, and compliance | sign-in, confirmations; a one-way hash enforces one trial per person |
| User IDs | Yes | No | Required | App functionality; Analytics; Account management | username, account reference, linked chess usernames |
| Address, Phone number, Race and ethnicity, Political or religious beliefs, Sexual orientation, Other info | No | | | | |
| User payment info | No | | | | Google Play takes the payment |
| Purchase history | Yes | No | Optional | App functionality; Account management | `StorePurchase` (`schema.prisma:2575`) |
| Credit score, Other financial info | No | | | | |
| Health info, Fitness info | No | | | | |
| Emails, SMS or MMS, Other in-app messages | No | | | | no messages between people. Questions to the coach are listed under "Other user-generated content" |
| Photos | Yes | No | Optional | App functionality; Account management | avatar (`/api/me/avatar/upload-url`) |
| Videos | No | | | | |
| Voice or sound recordings, Music files, Other audio files | No | | | | |
| Files and docs | No | | | | nothing is uploaded from files |
| Calendar events, Contacts | No | | | | |
| App interactions | Yes | No | **Required** today, Optional after C1 is fixed | Analytics | server events with the account reference (`packages/analytics/src/consent-exempt.ts`) |
| In-app search history | Yes | No | Optional | App functionality | the words are in the request address and the host keeps request logs |
| Installed apps | No | | | | |
| Other user-generated content | Yes | No | Optional | App functionality; Account management | coach questions, bio, notes on shared positions, reports, messages to support |
| Other actions | Yes | No | Required | App functionality; Personalisation | games, moves, puzzle answers, ratings, chosen level and goals |
| Web browsing history | No | | | | |
| Crash logs | Yes | No | Required | Analytics | Sentry. It is in `gradle/libs.versions.toml` but no Android code used it yet on 25 December: answer No to both rows if it is not in the final build |
| Diagnostics | Yes | No | Required | Analytics | an error report carries free memory, battery and network state, even with tracing off |
| Other app performance data | No | | | | |
| Device or other IDs | Yes | No | Optional | App functionality | push token, Firebase installation ID, our install id. All of them start only when the person turns notifications on |

"Optional" is true for the last row because the manifest already sets `firebase_messaging_auto_init_enabled` to `false`. It becomes false if another SDK in the final build sends an installation id at start (Sentry and PostHog both make one): then answer Required.

Google says "optional" may be claimed only if **all** users in all regions can decline.

## 8. Subscriptions and the one-time product

A payments profile must be linked first. Path: Monetize with Play → Products → Subscriptions, and → One-time products.

Limits: product id up to 40 characters, subscription name 55, up to 4 benefits of 40 characters (answer 140504); one-time title 55 (25 advised), description 200 (answer 1153481).

**Subscription**

| Field | Value |
|---|---|
| Product ID | `coaching` (8 of 40) |
| Name | `ReplayChess Coaching` (20 of 55) |
| Benefit 1 | `Reviews of your games in plain words` (36 of 40) |
| Benefit 2 | `Your mistakes turned into puzzles` (33 of 40) |
| Benefit 3 | `A coach that answers your questions` (35 of 40) |
| Benefit 4 | `Online games and arena tournaments` (34 of 40) |
| Description (internal) | `Full Coaching membership. Same content in both base plans.` (58 of 80) |

Benefits must not mention a trial or a price.

| | Base plan 1 | Base plan 2 |
|---|---|---|
| Base plan ID | `monthly` | `yearly` |
| Type | auto-renewing | auto-renewing |
| Billing period | monthly | yearly |
| Grace period | 7 days | 14 days |
| Account hold | default (60 days less the grace period) | default |
| Resubscribe | on | on |
| Plan changes | charge at the next billing date | the same |
| Price, tax-exclusive (US) | 5.00 USD **[decide]** | 50.00 USD **[decide]** |
| Offer ID | `trial-monthly` | `trial-yearly` |
| Offer eligibility | New customer acquisition: never had this subscription | the same |
| Offer phase | free trial, 7 days | the same |
| Back-end setting | `GOOGLE_PLAY_PRODUCT_ID_MONTHLY` = `coaching:monthly` | `GOOGLE_PLAY_PRODUCT_ID_YEARLY` = `coaching:yearly` |

The back-end tests use exactly these ids (`apps/web/lib/billing/stores/testing/google.ts`).

**One-time product**

| Field | Value |
|---|---|
| Product ID | `coaching_lifetime` (17 of 40) |
| Title | `Lifetime Coaching` (17 of 25) |
| Description | `The full Coaching membership with one payment. It does not renew. If you have a subscription, cancel it in Google Play.` (119 of 200) |
| Price (US) | 200.00 USD **[decide]** |
| Back-end setting | `GOOGLE_PLAY_PRODUCT_ID_LIFETIME` = `coaching_lifetime` |

**After the first bundle is uploaded:** Monetize with Play → Monetization setup → Real-time developer notifications: topic name, content "Subscriptions, voided purchases, and all one-time products", then "Send test notification". Details in `owner-steps.md`, step 21.

## 9. Closed test: 12 testers, 14 days

Applies if the account is **personal** and was made after 13 November 2023 (answer 14151465): "a minimum of 12 testers who have been opted in continuously for at least 14 days". An organisation account skips this.

**Rules that catch people out**

- Someone in the **internal** test cannot join the closed test: they "must first opt out of the internal test". Keep the internal group to two or three people who are not counted.
- Installing is not enough. The person must press "Become a tester" on the opt-in page with the Google account you listed, and must not leave.
- Google also looks at use: "insufficient tester engagement" is a named reason to ask for more testing.
- The closed test is reviewed by Google like a release, and it needs the complete App content section, Data safety included.

**Plan**

| Day | What | Done when |
|---|---|---|
| −7 to −1 | invite **20** people, collect the Google address of each phone, make the email list "Closed test 1" (Test and release → Testing → Closed testing → Manage track → Testers) | 20 addresses |
| 0 | upload the release bundle to the closed track, countries: all of theirs, feedback address `hello@playchess.tech`, send for review | "In review". Allow up to 7 days |
| R (approved) | send the opt-in link and the text below | |
| R+1 to R+2 | check "Testers opted in" on the track page. Chase until **at least 15** show | 15 or more |
| R+2 | day 1 of the 14. Write the date down | |
| R+5, R+9, R+13 | three short tasks to the testers (below); one new build in the middle with fixes | feedback written into a sheet: date, person, phone, finding, fix |
| R+16 | Dashboard → Apply for production access. Answers in the next table | sent |
| R+16 to R+23 | Google: "Review usually takes seven days or less" | access given |

So plan **four to five weeks** from the first upload to the public release.

**Message to the testers**

```text
Hello. Thank you for testing ReplayChess for Android.

1. Open this link on your phone, signed in with the Google account you gave me, and press Become a tester: [LINK]
2. Install the app from the Play Store link on the same page.
3. Please stay in the test for at least 14 days and open the app every few days. If you leave earlier, the test starts again for everybody.

This week: create an account, choose Not Now on the plan page, play two games against a bot and look up an opening you like.
Tell me what was unclear or broken: hello@playchess.tech, or the private feedback box in the Play Store.
```

Task for the second round: start the free trial (you are on the licence testing list, so nothing is charged), link a chess account, open one review, ask the coach one question. Third round: solve five puzzles, invite another tester to a game, turn notifications on, delete something you do not need.

Put every tester on Settings → License testing too, or real cards are charged in the closed test.

**Answers for "Apply for production access".** Fill in from the sheet, never from memory.

| Question (three groups) | Draft |
|---|---|
| How easy was it to recruit testers? | the truth |
| Engagement, and did use match what you expect from real users? | "[N] of [M] testers opened the app on [X] or more days. They signed up, played bots, linked a chess account, read reviews and solved puzzles. Unlike real users, they bought with a test card." |
| Feedback and how it was collected | "By email and through private feedback on Google Play. The main points were: [three points]." |
| Who is the app for? | "Chess players aged 16 and over who play regularly and want to learn from their own games." |
| What value does it give? | "It analyses the player's games, explains the moments that decided them and turns mistakes into puzzles that come back until they are solved." |
| Installs expected in the first year | the owner's honest estimate |
| What did you change because of the test? | "[list the fixes with their version numbers]" |
| Why is it ready? | "No open crash, all policy checks passed on a phone and a tablet, purchases tested with licence testers, and every finding of the test is fixed or answered." |

## 10. Release settings

| Setting | Value |
|---|---|
| Play App Signing | on, key made by Google |
| Automatic protection | leave off for version 1 until a signed-in build has been tested with it |
| Managed publishing | **on**, so that an approved release waits for the button |
| Staged roll-out | not available for the first production release; from 1.0.1 use 10%, 50%, 100% |
| Pre-launch report | read it after every upload |
| In-app updates | none in version 1; an old build is stopped by the server (R10) |
