# 11. Onboarding, profile, settings, accounts, trust and system surfaces: native build spec

Scope: onboarding; own / other / private / guest profile; profile edit and avatar; stats, rating history, games tab, milestones; settings (board, pieces, sounds, training, appearance, notifications, account, connected accounts, membership); Chess.com linking and Lichess OAuth; import status; blocks and reports; help, contact, legal; system notices and maintenance; consent.

Path shorthand used in citations: `W/` = `apps/web/`, `C/` = `packages/contracts/src/http/`, `S/` = `packages/contracts/src/socket/`, `DR/` = `~/.config/replay-chess/build/design-ref/project/v2/`. A citation without a line number means the whole small file.

Not specified here (other analysis files own them): the design tokens and board renderer, auth screens (sign in / sign up / reset), store purchases in depth, coach chat, review, train, play. This file says where it hands over to them.

---

## 0. Ground rules for every call in this file

1. **Auth.** Send `Authorization: Bearer <Clerk session token>` and no cookies. The CSRF rule in the middleware refuses only cookie-authenticated cross-site writes; "Bearer and cookieless calls are never blocked here" (`W/lib/auth/route-classes/rules.ts:44-88`). Do not send an `Origin` header.
2. **Envelope.** Success `{data, meta?}`; error `{error:{code,message,fields?,details?,retryAfterSec?,requestId}}`. Treat an unknown `code` as `internal`.
3. **Pages gate, the API does not.** Onboarding redirects, member gates and the maintenance page live in page code and middleware for documents only. The native app must run the same rules itself: section 3.2 (onboarding resolver), section 5.1 (member gating of settings), section 12 (maintenance).
4. **Idempotency-Key** (a UUID, one per user intent, reused on retries of the same intent) is required on: `POST /api/accounts/chesscom`, `POST /api/checkout`, `POST /api/reports`, `POST /api/contact`, `POST /api/me/export`, `POST /api/me/games/review-batch`.
5. **ETag reads.** `GET /api/me` and `GET /api/me/preferences`, `/api/me/rating-history`, `/api/me/stats`, `/api/me/milestones` are `private, no-cache` with a strong ETag. Send `If-None-Match`; a 304 keeps the cached body.
6. **Flags.** `GET /api/me` returns `flags`. The ones that change these screens: `account-v3` (all P10 routes answer 404 when off), `import-v3` (all `/api/accounts*` and `/api/import*` routes answer 404 when off), `train` (Settings > Training), `weakness` (weakness block), `tournaments-v3` (tournament notification rows). Off means hide the row, never show an error.
7. **Realtime.** The user socket room patches these screens. HTTP polling is a fallback used only while the socket is not live.

| Event (user room) | Payload | Native reaction |
|---|---|---|
| `import:progress` | `{v:1,runRef,provider,phase:"reading"\|"saving",seen,imported,total\|null,analysed}` (`S/user.ts:40`) | patch the run and account card; no refetch |
| `import:finished` | `{v:1,runRef,provider,imported,skipped,total,newGames,analysisQueued,analysed,firstReviewGameRef\|null}` (`S/user.ts:53`) | account `linked`, `importedCount += newGames`, refetch accounts, stale games and home, toast on Settings |
| `import:failed` | `{v:1,runRef,provider,code,retryAt\|null,imported,total\|null}` (`S/user.ts:68`) | `code=rate_limited` is a pause, not a failure: `nextAllowedSyncAt = retryAt` |
| `entitlement:changed` | `{v:1,entitlement,subscriptionUpdatedAt,paymentFailed?,cause?}` (`S/user.ts:84`) | write `entitlement` into the `/api/me` cache; refresh membership |
| `prefs:updated` | `{v:1,version}` (`S/user.ts:270`) | if `version` > local version, GET preferences |
| `profile:updated` | `{v:1,fields[],private?}`; fields `displayName, avatar, bio, country, visibility, username, timeZone` (`S/user.ts:280-293`) | refetch `/api/me`, `/api/me/profile`, own public body |
| `blocks:changed` | `{v:1,username,blocked}` (`S/user.ts:296`), sent to the blocker only | patch the viewer state of that player |
| `export:ready` | `{v:1,jobRef,expiresAt}` (`S/user.ts:304`) | export row becomes ready; toast "Your data export is ready"; de-duplicate by `jobRef` |
| `milestone:awarded` | `{v:1,kind,...}` (`S/user.ts:316`) | achievement toast; stale milestones |
| `analysis:done`, `analysis:batch` | see the review spec | own Games and Stats refetch, at most once per 3,000 ms (`W/features/profile/ProfileScreen.tsx` `OWN_ANALYSIS_REFRESH_MS`) |
| `system:notice` (all sockets) | `{notice: SystemNoticeV1\|null}` (`S/system.ts:14`) | section 12 |

---

## 1. Navigation map

| Web route | Native destination | Entry |
|---|---|---|
| `/onboarding/{welcome,link,confirm,level,goals,plan,activating,done}` | `Onboarding` flow, full screen, no tab bar | after sign-up, or at launch when the resolver says so |
| `/profile` → `/@{me}` | own Profile, pushed on the current tab | the avatar in the top bar of every tab root (critic: five tabs, no Profile tab, `ARCHITECTURE.md` R7; the board `DR/V4iPhoneProfile` still draws six) |
| `/@{username}`, `/u/{username}` | `Player(username)` pushed | any player name, search, universal link |
| `/profile/edit` | `ProfileEdit` pushed | own profile pencil icon; Settings > Account > "Edit profile" |
| `/settings` | `Settings` list | gear in the own profile's header (critic: Profile is a pushed screen, so its header also has a back button) |
| `/settings/{board,pieces,sounds,training,appearance,notifications,account,connected,membership}` | pushed detail | list rows, deep links |
| `/membership` | Settings > Membership | redirects |
| `/help`, `/contact`, `/privacy`, `/terms`, `/cookies`, `/licenses` | section 11 | Settings footer group (new on native), error states |

Universal links / App Links to claim: `/@*`, `/u/*`, `/settings`, `/settings/*`, `/onboarding*`, `/profile`, `/profile/edit`, and the Lichess callback path of section 4.3. Unknown `?tab=` or `?pool=` values fall back to `overview` and the server's `defaultPool`.

---

## 2. Preferences (all keys)

### 2.1 Endpoint and sync rules

- `GET /api/me/preferences` (`C/registry/play.ts:172`) → `{prefs: PreferencesV1, version:int, updatedAt:iso|null}`. No row yet: `version 0`, `updatedAt null`, all defaults. ETag is the version.
- `PATCH /api/me/preferences` (`C/registry/play.ts:183`) body `{patch, baseVersion}` → the same shape. `patch` is a deep partial; the merge is per leaf, last write wins, never 412. Unknown keys are dropped, a wrong type is 400. Body and stored JSON are at most 4,096 bytes. Limit 120 per 60 s per user. `null` resets a leaf only in the `play` section.
- Apply locally first, then debounce 500 ms and send one PATCH with all changed leaves. Retry at 1 s, 3 s, 9 s (`C/preferences.plain.ts:93`). Persist unsent patches on disk (the web key is `rc:prefs:pending`, `C/preferences.plain.ts:89`) and send them at next launch or reconnect. Flush on app background.
- Saved indicator: after a successful flush show `SAVED · SYNCED` for 2,600 ms (`C/preferences.plain.ts:91`). After the last retry fails show `SAVED ON THIS DEVICE · Couldn't sync` with **Retry**. On a phone detail screen the indicator is the 11 pt mono word `SAVED` in the header's right slot, colour `good` (`DR/V4iPhoneSettings`).
- Cold start: read the cached document, apply it before the first frame, then GET. Stale time 5 min; refetch on `prefs:updated`.

### 2.2 Keys, types, defaults and effect

Defaults: `C/preferences.plain.ts:12-83` and `:103-122`. Effects: `W/lib/prefs/apply-css.ts`, `W/components/board/board.css:344-360`, `W/app/globals.css:581-664`.

**`board`**

| Key | Values | Default | What it changes |
|---|---|---|---|
| `board.theme` | `graphite` `walnut` `sage` `contrast` | `graphite` | square colours (table below) |
| `board.coords` | `off` `outside` `inside` | `inside` | off hides; inside draws in the squares; outside draws in the page margin in the soft text colour, rank labels 1.4 em left of the board, file labels 1.5 em below it, so reserve 16 pt left and bottom |
| `board.lastMove` | bool | `true` | the last-move square tint on every non-thumbnail board |
| `board.legalMoves` | bool | `true` | dots on empty targets, rings on captures |
| `board.orientation` | `auto` `white` | `auto` | `auto` puts Black at the bottom in games the member plays as Black; `white` never flips |
| `board.input` | `click` `drag` `both` | `both` | which gestures move a piece |
| `board.premove` | `off` `one` `three` | `one` | premove queue length 0 / 1 / 3; only timed games against people (`W/features/settings/premove-queue.ts`) |
| `board.autoQueen` | bool | `false` | off shows the promotion chooser each time |
| `board.tapConfirm` | bool | `false` | a move needs a second tap on the target; phones and tablets only, so it applies on every native device |

| Theme | Light edge / centre | Dark edge / centre | Coordinates on light / dark | Label and note |
|---|---|---|---|---|
| graphite | oklch(.922 0 0) / oklch(.97 0 0) | oklch(.269 0 0) / oklch(.205 0 0) | root tokens | "Graphite" "ReplayChess default" |
| walnut | `#ddd4c3` / `#e9e2d4` | `#836c5a` / `#8f7865` | rgba(110,88,70,.85) / rgba(233,226,212,.85) | "Walnut" "Warm, soft contrast" |
| sage | `#d6dac9` / `#e3e6d8` | `#6b7b5f` / `#77876a` | rgba(95,110,82,.85) / rgba(227,230,216,.85) | "Sage" "Muted green" |
| contrast | `#ece5d6` / `#f6f1e6` | `#243f58` / `#2c4a66` | `#2c4a66` / `#f6f1e6`; last move rgba(232,170,40,.6) | "High contrast" "For low vision and glare" |

(`W/app/globals.css:373-383`, `:638-663`.)

**`pieces`**

| Key | Values | Default | What it changes |
|---|---|---|---|
| `pieces.set` | `replaychess` | `replaychess` | the only set; the two "Artwork to commission" cards on the board are not built |
| `pieces.shadow` | `classic` `flat` | `classic` | classic: drop shadow 0/2/3 black 30 % (black pieces fading out 50 %), 0/6/6 35 % while lifted; flat: none (`board.css:144-171`, `:352`) |
| `pieces.size` | `standard` `large` | `standard` | inset in the square 7.5 % or 3.5 % per side (`board.css:140`, `:355`); thumbnails always standard |
| `pieces.animation` | `off` `fast` `normal` | `normal` | slide time 1 / 90 / 180 ms, ease-out (`board.css:18`, `:356-359`) |
| `pieces.materialDiff` | bool | `true` | captured pieces and `+N` beside each player |

**`sound`**

| Key | Values | Default | What it changes |
|---|---|---|---|
| `sound.volume` | int 0–100 (UI step 5) | `60` | master gain for board sounds and coach voice; 0 reads "Muted" |
| `sound.board` | bool | `true` | move, capture, check, game end |
| `sound.lowTimeTick` | bool | `true` | one tick a second from 0:10 |
| `sound.coachVoice` | bool | `true` | coach lines are spoken after the text is shown and verified; never while a clock runs |
| `sound.voiceRate` | `"0.9"` `"1"` `"1.2"` (strings) | `"1"` | speech rate |
| `sound.haptics` | bool | `true` | haptics in the apps (critic: being added, B12; treat a missing key as `true`) |

**`ai`** (critic: being added, `ARCHITECTURE.md` R16)

| Key | Values | Default | What it changes |
|---|---|---|---|
| `ai.permission` | `unset` `allowed` `declined` | `unset` | whether games and questions may be sent to the AI provider; anything but `allowed` makes coach calls from the apps answer 403 `ai_permission_required` |
| `ai.version` | int | current 1 | the consent text the answer belongs to; send it with every answer; `ai.at` is set by the server |

**`appearance`**

| Key | Values | Default | What it changes |
|---|---|---|---|
| `appearance.theme` | `light` `dark` `system` | `system` | app theme |
| `appearance.dimBoardInDark` | bool | `true` | in dark theme only, board squares at brightness .85 (pieces are not dimmed) |
| `appearance.motion` | `system` `reduce` `full` | `system` | `reduce` removes slides, pulses, shakes; `full` overrides the OS setting. On native keep `full` but still honour the OS Reduce Motion switch for large movement (Apple and Google accessibility guidance); see owner decision 9 |
| `appearance.language` | `en` | `en` | none yet |
| `appearance.singleKeyShortcuts` | bool | `true` | web keyboard only. Show on iPad only if a hardware keyboard layer is built; otherwise hide and leave the value alone |

**`notifications`**

| Key | Values | Default |
|---|---|---|
| `notifications.channels.challenge.{push,email}` | bool | T / F |
| `notifications.channels.tournament_start.{push,email}` | bool | T / T |
| `notifications.channels.tournament_new.{push,email}` | bool | F / F (never shown: `W/features/notifications/tournament-rows.ts`) |
| `notifications.channels.review_ready.{push,email}` | bool | T / F |
| `notifications.channels.mistakes_due.{push,email}` | bool | T / F |
| `notifications.channels.weekly_progress.{push,email}` | bool | F / T |
| `notifications.channels.product_news.{push,email}` | bool | F / F |
| `notifications.reminderTime` | `08:00` `13:00` `19:00` `21:30` | `19:00` |
| `notifications.quietHours.enabled` | bool | `true`; the window is fixed 22:00–08:00 member local time (`C/notifications.plain.ts:61-67`) |

The server derives the UTC reminder minute and quiet window from these plus `users.timeZone`; the reminder runs only if `mistakes_due.push` or `.email` is on (`W/lib/prefs/derived.ts`).

**`play`** (last choices of the play hub; every leaf optional, `null` clears): `lastTab` legend|bot|friend|online; `tc` `1+0 2+1 3+0 3+2 5+0 5+3 10+0 15+10 30+0`; `botStrength` 400|800|1200|1600|2000; `friendStart` start|legend; `friendRated` bool; `onlinePosition` legend|start; `colorBot`, `colorOnline` white|random|black. Written by the play hub, not by settings.

**Training settings are not in this document.** They are `users`/train columns written by `PATCH /api/train/prefs` (section 5.6).

**Device-only values** (never synced; keep in local storage): notification pre-prompt snooze (30 days), time-zone "Keep" (30 days per device/stored pair), push switched off on this device, skipped-games banner dismissal, consent mirror.

---

## 3. Onboarding

### 3.1 Data

- State: `GET /api/me` → `data.onboarding` `OnboardingView {step, done, ratingBand, ratingBandSource, initialRating, goals[], dailyMinutes, onboardedAt}` (`C/onboarding.ts:102`), `data.accounts[]` `{provider, username, status, lastSyncAt}`, `data.import`, `data.entitlement`. `entitlement.trial.eligible` already includes the trial ledger (`W/app/api/me/route.ts` `withLedgerEligibility`).
- Write: `PATCH /api/me/onboarding` (`C/registry/onboarding.ts:16`), 60 per 60 s, at most 2,048 B, strict body (`C/onboarding.ts:79`):

| Field | Type |
|---|---|
| `step` | `welcome link confirm level goals plan activating` (never `done`) |
| `ratingBand` | `new_to_chess under_800 r800_1200 r1200_1600 r1600_2000 r2000_plus` or null |
| `ratingBandSource` | `self`, `chesscom:(bullet\|blitz\|rapid\|daily)`, `lichess:(bullet\|blitz\|rapid\|classical\|daily)` |
| `initialRating` | int 100–3000 |
| `goals` | unique subset of `stop_blundering learn_openings improve_endgames study_legends play_friends` |
| `dailyMinutes` | `5 \| 10 \| 20` |
| `timeZone` | IANA zone |
| `complete` | `true`, exclusive with `step`; 409 `conflict {reason:"plan_required"}` without entitlement |

The step never moves backwards on the server, so a retried or reordered PATCH is harmless. The first PATCH of a session carries `timeZone` when the device zone differs from `me.user.timeZone`.

- Save behaviour (`W/lib/api/mutations/onboarding.ts:28-32`): navigate as soon as the PATCH answers or after 1,500 ms, whichever is first; keep retrying at 1 s, 3 s, 9 s for network, 429 and 5xx; if it still fails, toast "Couldn't save. We'll retry." The next launch re-derives the step from the server.

### 3.2 Resolver (run at launch, after sign-in and after returning from checkout)

`member = entitlement.entitled || user.role == admin || !entitlement.paywall` (`W/lib/onboarding/resolve.ts:47-50`).

1. `done && member` → main app (or the saved deep link).
2. `member` and stored step is plan, activating or done → **Done**.
3. Otherwise by step: welcome → Welcome; link → Level if an active link exists, else Link; confirm → Confirm (Lichess) if Lichess is linked, else Link; level → Level; goals → Goals; plan → Plan; activating → Activating if a checkout is known pending and younger than 30 min, else Plan with the abandoned banner; done → Plan.
4. A screen may be at most one step ahead of the stored step; back is always allowed (`resolve.ts:133-172`).

`pendingCheckoutAt` is not in `/api/me`. Native keeps its own `{checkoutSessionId, startedAt}`; with store purchases, use the StoreKit / Play Billing pending transaction instead.

### 3.3 Frame (`W/components/onboarding/onboarding.css`, compact block; `DR/V3iPhoneOnb*`)

- Header 44 pt under the safe area: 44×44 back chevron (empty on Welcome and Done), centred mono label 11/1.3, tracking .12 em, upper case, soft colour; right a 64 pt "Sign out" 13 pt link. Label: "Welcome" / "Step N of 4 · Accounts|Level|Goals|Plan" / "All set" (`W/lib/onboarding/steps.ts:105`).
- Below it 4 equal segments, 3 pt high, gap 4, side inset 16; on = accent, off = text at 12 %. Filled count: welcome 0, link and confirm 1, level 2, goals 3, plan and activating 4, done 4.
- Body scrolls, padding 18/16/12, gap 10. H1 serif 32 pt. Lead 15 pt.
- Footer pinned: top border, padding 10/16/max(16, safe bottom), stacked with the primary on top; primary 48 pt high, full width; Skip centred text, 44 pt target.
- Large text or a short phone: the body scrolls, cards keep their height, the inline board hides when less than 220 pt remains.
- Tablet portrait: header 60 pt with logo, one centred column inset 56, H1 52 pt, board 440 pt above the H1, footer in a row.
- Back targets: link → welcome; confirm → link; level → confirm of the linked account, else link; goals → level; plan → goals; activating → plan (`steps.ts:117-136`). Support the iOS edge swipe and Android predictive back with the same targets; on Welcome and Done the system back leaves the app.
- Every step moves accessibility focus to the H1.

### 3.4 Welcome (step 0)

Name: account username, else first linked username, else first word of `user.name` unless it is "Anonymous User", else the email local part without `+tag`, else "there" (`W/lib/onboarding/display-name.ts`).

- Overline "Welcome". H1 "Welcome, {name}."
- Lead: "ReplayChess is your chess coach. It analyses your Chess.com games, finds the mistakes you keep making, and turns them into a short daily plan of reviews and puzzles."
- Four rows, 40 pt, grid 28 / 1fr / auto, hairline between: `01` "Link Chess.com or Lichess" `30 S`; `02` "Tell us your level" `10 S`; `03` "Pick your goals" `10 S`; `04` one of "Start your free trial" `7 DAYS FREE` (trial eligible) / "Start your membership" (trial used) / "Your free trial has started" `{d} DAYS LEFT` or `TRIAL` / "Your membership is active".
- Hint: "About a minute. You can change all of it later in Settings."
- Inline board, FEN `b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24`, not interactive, accessibility label "Kasparov vs Topalov 1999, after 23…Qd6. White to move.", label "Your first legend position".
- Primary "Get Started": PATCH `{step:"link"}` (or `level` when already linked) → Link or Level.

### 3.5 Link (step 1)

H1 "Bring your games." Text: "We read your public games so the coach can start from how you really play. We never ask for your password."

**Chess.com card** (padding 16): title "Chess.com", right "Public games only"; field label "Chess.com username", max 25 characters, no autocapitalise, no autocorrect; button "Look Up Profile" (busy "Looking up…").

- Client check: strip one leading `@`, trim, `^[A-Za-z0-9_-]{3,25}$`.
- Call `POST /api/accounts/chesscom/lookup {username}` (`C/registry/accounts.ts:47`; 10 per 60 s per user and 30 per 60 s per IP). 200 → `LookupData {status: found|private|no_games, profile{username, displayUsername, name, avatarUrl, countryCode, joinedAt, title}, ratings, headline{timeClass, rating}|null, totalRatedGames}` (`C/accounts.ts:104`).

| State | Line under the field |
|---|---|
| found | "Found **{displayUsername}** · Rapid 1184 · 480 rated games" (fill background, check icon) |
| no_games | "Found **{displayUsername}** · no rated games yet" |
| 404 not_found | "We couldn't find “{typed}” on Chess.com. Check the spelling; usernames have no spaces." |
| invalid format | "Chess.com usernames are 3–25 letters, digits, - or _." |
| private | "This profile is closed or its games are private, so we can't import them. You can still continue and play here first." |
| 429 | "Chess.com is limiting lookups right now. Try again in {m:ss}." counting down from `retryAfterSec` |
| 409 linked_elsewhere | "This Chess.com account is linked to another ReplayChess account. Sign in with that account, or contact us." ("contact us" opens Contact with topic `importing`) |
| 502 | "Chess.com didn't answer. Try again in a moment." |

Never render `avatarUrl`; show initials (`C/accounts.ts:152`, rule D4-26).

**Lichess card**: "Lichess" + "Opens Lichess to approve read-only access." + button "Connect Lichess". While the auth sheet is open: "Waiting for Lichess…". Errors under the text: denied "Access wasn't approved on Lichess. Try again, or skip."; already_linked "You already have a Lichess account linked. Disconnect it in Settings first."; linked_elsewhere "This Lichess account is linked to another ReplayChess account."; rate_limited "Too many attempts. Wait a minute, then try again."; other "Lichess didn't answer. Try again." Flow in section 4.

**What we import card**: "Your last 12 months of rated games, in the background"; "Ratings per time control, to pitch the coach at your level"; "New games every day, until you disconnect"; with a cross icon "Never your password, messages or friends"; "Disconnect any time in Settings · Connected accounts."

Footer: primary "Continue" (found or no_games → Confirm; private → PATCH `level` → Level; nothing looked up → announce "Look up your profile first."); "Skip for now" → PATCH `{step:"level"}` → Level.

### 3.6 Confirm (step 1)

H1 "Is this you?" Text: "Check the profile before we import. Importing starts as soon as your trial begins, and runs in the background."

- Profile card: 40 pt initials disc, handle 18 pt medium, meta "Chess.com · joined March 2021 · Portugal" (omit missing parts); 4 tiles Rapid, Blitz, Bullet, Daily (Lichess: Classical instead of Daily), value mono 18 pt or "—"; row "Rated games" / N. With 0 rated games: "No rated games yet. The coach will start from your first game here."
- Recent games card: heading "Most recent games of {N}"; at most 3 rows on phones, 5 on tablets: result tag WIN / LOSS / DRAW, "{opponent} ({rating})", opening, day. Empty "No recent rated games." / private "Nothing to import yet." / unavailable "Couldn't load recent games." **There is no API for these rows today**; see backend change B3. Until it ships, hide the card.
- States: loading (skeletons, primary disabled), found, no_games, private, provider down "{Provider} didn't answer. Try again in a moment." + "Try Again", rate limited "Too many attempts. Try again in {m:ss}."
- Primary "That's Me": Chess.com → `POST /api/accounts/chesscom {username, context:"onboarding"}` with one Idempotency-Key per screen (`C/registry/accounts.ts:62`; 5 per 60 s; 201 new, 200 same link). The server advances the step to `level` and stores the suggested band; use `data.onboarding`. Errors: "Chess.com didn't answer. Try again in a moment." (502), "Couldn't link the account. Try again." (other). Lichess and private profiles → PATCH `level`.
- Secondary "Not Me": Chess.com → back to Link with the field empty and focused. Lichess → `DELETE /api/accounts/lichess` first; failure "Couldn't remove the Lichess link. Try again."

### 3.7 Level (step 2)

H1 "Where are you now?" With a suggestion: "From Chess.com: Rapid 1184. We picked the band for you; change it if it feels off." Without: "No linked account, so pick the band that fits. A rough guess is fine; the coach adjusts after a few games."

- Legend "Your level"; single-choice chips, 44 pt, gap 8: "New to chess", "Under 800", "800–1200", "1200–1600", "1600–2000", "2000+".
- Suggestion (`W/lib/onboarding/suggest-band.ts:79`): class with the most rated games, preferring classes with ≥ 10 games, tie order rapid, blitz, bullet, daily, classical (classical is not used for Chess.com). Lichess offsets: bullet −50; blitz, rapid, classical −100. Clamp 400–2400. Cut-offs 800, 1200, 1600, 2000.
- Midpoints when the member chooses another band: 400, 700, 1000, 1400, 1800, 2100 (`suggest-band.ts:28`).
- Save `{step:"goals", ratingBand, ratingBandSource, initialRating}`; source is the suggestion's (`chesscom:rapid`) while its band is kept, else `self`.
- Note: "Puzzles start near {floor(initialRating/50)*50}, and coach lines skip what you already know." or "Pick one to continue."
- Board "A puzzle at your level": sample per band (`W/lib/onboarding/sample-puzzles.ts`); default band 800–1200; none for "New to chess" ("We'll start with how the pieces work together, not ratings."). Caption "Puzzles and coach lines are pitched at your band and move with you as you improve."

| Band | FEN | Rating |
|---|---|---|
| under_800 | `1r3rk1/pb3pp1/3b3p/2p5/3P2n1/3Q1N2/6PP/R3R1NK b - - 0 26` | 794 |
| r800_1200 | `r3k2r/1p3p2/1np2pb1/p2p3p/3P1b1P/2NBP1P1/PP1K1P2/R6R w kq - 0 16` | 1150 |
| r1200_1600 | `8/6R1/6p1/8/5Pk1/1P4Pp/1r5P/6K1 b - - 4 31` | 1538 |
| r1600_2000 | `4r1k1/1pp3p1/1p3p1p/1P2p3/2PnR2N/3P4/r4PPP/4R1K1 w - - 0 21` | 1691 |
| r2000_plus | `r1b1qr1k/pp2b1p1/4Qn1p/4Np2/2BPnB2/4P3/PP3PPP/R4RK1 w - - 2 16` | 2123 |

Primary "Continue"; "Skip" → PATCH `{step:"goals"}` only.

### 3.8 Goals (step 3)

H1 "What do you want from it?" Text "Pick any. Your Home screen leads with these."

- Legend "Goals", multi-choice chips with a 16 pt check when on: "Stop blundering", "Learn openings", "Improve endgames", "Study legends", "Play friends". First value: saved goals, else Stop blundering + Study legends.
- Legend "Time a day": segmented 5 / 10 / 20 min (76 pt each), default 10.
- "Your day" card, header "{M} MIN A DAY" (`W/lib/onboarding/day-preview.ts:86-131`):

| Goal | Row title / description | Weight |
|---|---|---|
| Stop blundering | Mistake Bank review / Positions from your own games | .45 |
| Learn openings | Opening line / One line you actually play | .25 |
| Improve endgames | Endgame drill / King and pawn technique | .25 |
| Study legends | Legend position / Play a famous moment | .3 |
| Play friends | Challenge a friend / Send a link from any position | "ANYTIME", no minutes |

Minutes: `max(1, round(total * w / sum(w)))`, then add or remove 1 minute on the largest weight (first in chip order on ties, never below 1) until the sum equals the total; if every row is 1 and the sum is still over, show the true sum. Empty: "Choose a goal to see a sample day." and status "Pick at least one goal to continue." with Continue disabled.

Save `{step:"plan", goals, dailyMinutes}` (members: then go to Done). "Skip" saves `{step:"plan", goals:["stop_blundering"], dailyMinutes:10}`.

### 3.9 Plan (step 4)

This step sells a subscription, so its native form depends on owner decision 1 (store billing). The layout and states stay the same; only the purchase call changes.

| | Trial eligible | Trial used |
|---|---|---|
| H1 | "Start your 7-day free trial." | "Start your membership." |
| Lead (web) | "A card is needed now; nothing is charged today. One free trial per person." | "Your free trial has been used. Billing starts today." |
| CTA | "Start 7-day free trial" | "Start Coaching" |

- Plan choice: Monthly $5 "Cancel any time"; Yearly $50 "About $4.17 a month", tag "−17%"; Lifetime $200 once, H1 "Get lifetime access." On native show the store's localised price, never these constants.
- Features: "Analysis of every Chess.com game you play"; "Your recurring mistakes, found and ranked"; "Daily puzzles built from your own mistakes"; "Ask the coach about any move, fair use applies".
- "What happens after you start" table (phone): Today "Recent games analysed" (linked) / "Games analysed as you play"; Tomorrow "First puzzles from your mistakes"; Week 1 "Weakness Profile ready".
- Busy "Opening secure checkout…" (web). Banners: failed "Card wasn't accepted. Nothing was charged."; abandoned "Checkout wasn't finished. Pick a plan to try again." (`W/lib/onboarding/plan-view.ts:169-170`). Error "Couldn't open checkout. Nothing was charged." + Retry + request id; unavailable "This plan is not available right now."
- Web call, for reference and for the backend's shape: `POST /api/checkout {plan: monthly|yearly|lifetime, source:"onboarding", returnPath?, theme?}` → `{checkoutUrl, sessionId, plan, trial, chargeDate, priceCents, currency, interval}` (`C/registry/activation.ts:17`), then poll `GET /api/billing/activation?checkout_id=&force=1`.
- Store requirements to add on native: Restore purchases, Terms and Privacy links, renewal terms next to the button.
- **There is no way past Plan without membership on web**: only members reach Home. See owner decision 2; App Review normally expects a usable free path or a clear subscription gate with restore.

### 3.10 Activating

Shown between purchase and entitlement. Poll `GET /api/billing/activation` at 2, 4, 8 s … up to 30 s, and listen for `entitlement:changed`.

| Phase | Actions |
|---|---|
| polling | "Continue in Background" → Done |
| stalled (after 12 s) | "Contact Support", "Check Again" (busy "Checking…", sends `force=1`) |
| success | tag "Active"; "Your free trial has started." or "Your membership is active." with body "Thanks for joining. Continue to finish setting up."; button "Continue" |
| failed declined / cancelled | go to Plan with the failed / abandoned banner |
| unpaid | "Checkout wasn't finished", "Finish Checkout" or "See Plans" |
| not_found | "No open checkout for this link.", "See Plans" |

With StoreKit / Play Billing this screen collapses to "verify the transaction with the server": keep polling, stalled and success.

Under it: the import card (3.12) in context `activating`, caption "Your first legend position is ready: Kasparov vs Topalov, White to move.", label "While you wait".

### 3.11 Done

- On appear: if entitled, `PATCH {complete:true}`; button text "Almost there…" until it answers; 409 `plan_required` → Plan. If not yet entitled, poll `/api/me` every 5 s × 6, then 15 s, for 180 s, and complete when `entitlement.entitled` turns true.
- Tags: "Setup complete"; "Trial · {N} days left" / "Trial starting…" / "Payment being confirmed…" (`W/lib/onboarding/done-view.ts:24`).
- H1 "You're set." Body, linked: "The coach is analysing your {Chess.com|Lichess|Chess.com and Lichess} games now. Your first review and puzzle set land on Home. Warm up with a classic position while you wait." Not linked: "Your first review and puzzle set land on Home after your first game here. Warm up with a classic position."
- Import card in context `done`. Board label "Wijk aan Zee · 1999 · White to move", caption "Kasparov vs Topalov. Kasparov found a rook sacrifice here. Can you?"
- Primary "Go to Home"; phone secondary "Play First Legend Position" → legend `kasparov-topalov-1999`, entry `onboarding`.
- Ask for push permission here only through the pre-prompt of section 7.3, never cold.

### 3.12 Import progress card (`W/lib/onboarding/import-card.ts`)

Input: newest run of `GET /api/import/status` (`{runs[≤5], firstReview{gameRef, analysisStatus, momentsCount}|null}`, `C/import.ts:22`), linked providers, entitled, trial.

| State | Label · count | Bar | Hint |
|---|---|---|---|
| none (no link) | "Your games" | – | "Link Chess.com or Lichess any time in Settings · Connected accounts" (link) |
| waiting | "Importing games" | – | activating: "Waiting for {your trial\|your membership} to start. Runs in the background either way."; done: "Starts as soon as {…} is confirmed." |
| queued | "Importing games" · "{i} / {t}" if known | indeterminate "Starting" or "Paused" | "Starting the import. {tail}" or "{Provider} asked us to slow down; the import carries on by itself. {tail}" |
| reading | "Importing games · {seen} found" | indeterminate | {tail} |
| saving | "Importing games" · "212 / 480" | determinate | done + ETA: "About N minutes left. We'll show your first review on Home." else {tail} |
| imported | "Imported" · "{n} games" | – | "The coach found {n} moments in your last game. They're first on Home." / "Your first review is being prepared." / "Your first review is ready. It's first on Home." / "Your last game was clean. Nice." |
| empty | "Imported" · "0 games" | – | "Nothing to import yet. Your first game here starts your Mistake Bank." |
| failed | "Import stopped at {i} of {t}" (bad tone) | – | "{Provider} stopped answering. We'll retry in the background, or you can now." + "Retry Import"; not_found "{Provider} can't find this account any more. Check it in Settings · Connected accounts"; closed "{Provider} says this account is closed. Check it in …" (no retry) |

`tail`: activating "Runs in the background either way."; done "We'll show your first review on Home." ETA: < 60 s "Less than a minute", < 90 s "About a minute", else "About {round(s/60)} minutes". Retry: `POST /api/import/{ref}/retry` (member, 202, 1 per 30 s). Fallback polling while the socket is down: 3 s × 10, then 10 s, for 10 min.

---

## 4. Linking Chess.com and Lichess

### 4.1 Endpoints (all need flag `import-v3`; 503 `maintenance` while a notice affects `import`)

| Call | Auth | Notes |
|---|---|---|
| `GET /api/accounts` (`C/registry/accounts.ts:35`) | user | `{items[≤2] LinkedAccountView}` (`C/accounts.ts:149`): `provider, username, displayName, avatarUrl (never render), title, ratings, headline, totalRatedGames, verified, status linked\|waiting_for_membership\|queued\|syncing\|rate_limited\|error, autoImport, lastSyncAt, lastSyncOkAt, nextAllowedSyncAt, nextAutoSyncAt, importedCount, skippedCount, lastError{code not_found\|closed\|upstream\|timeout\|rate_limited\|internal, at, retryAt}\|null, run RunView\|null` |
| `POST /api/accounts/chesscom/lookup` | user | section 3.5 |
| `POST /api/accounts/chesscom` | user | `{username, context: onboarding\|settings}`, Idempotency-Key → `{account, run, onboarding}`; 409 `linked_elsewhere`, `already_linked`, `profile_closed` |
| `POST /api/accounts/{provider}/sync` | member | 202 `{run}`; 1 per 30 s; 409 `sync_running`; 429 |
| `PATCH /api/accounts/{provider}` | user | `{autoImport, timeZone?}`; send `timeZone` when it differs from `me.user.timeZone` |
| `DELETE /api/accounts/{provider}?deleteGames=0\|1` | user | `{removed:true, purge:{games}\|null}` |
| `GET /api/import/status`, `POST /api/import/{ref}/retry` | user / member | section 3.12 |

One account per provider. A non-member's link waits (`WAITING_FOR_MEMBERSHIP`) and starts when entitlement begins. Window: last 12 months, newest 2,000 rated standard games.

Chess.com needs no OAuth: the link is by public username and stays `verified:false`.

### 4.2 Why the web Lichess flow does not work in an app

`GET /api/accounts/lichess/start` is a browser navigation that needs a signed-in Clerk **cookie** session; it stores verifier, state and `sub` (the Clerk user id) in the HttpOnly cookie `rc_lichess_pkce` (10 min, path `/api/accounts/lichess`) and the callback requires that cookie and the same signed-in viewer, otherwise it answers `reason=state` (`W/lib/accounts/lichess-oauth.ts:62-84`, `:105-140`). An `ASWebAuthenticationSession` or Custom Tab has no Clerk cookie, and the app cannot attach a Bearer header to that navigation. Embedded web views are not an option (Lichess may block them and stores reject credential entry in them).

### 4.3 Native flow (needs backend change B1)

Public-client PKCE (RFC 8252), no scopes, the same as web:

1. App generates `verifier` (43–128 URL-safe characters), `challenge = base64url(SHA-256(verifier))`, `state` (≥ 128 random bits). Keep them in memory plus encrypted storage for 10 min, because Android may kill the process.
2. App opens the system auth session with
   `https://lichess.org/oauth?response_type=code&client_id={LICHESS client id}&redirect_uri={R}&code_challenge_method=S256&code_challenge={challenge}&state={state}` (parameters exactly as `W/lib/accounts/lichess.ts:62-73`; no `scope`).
   - iOS: `ASWebAuthenticationSession` with callback `.https(host:path:)` on iOS 17.4+, custom scheme below; `prefersEphemeralWebBrowserSession = false` so an existing Lichess login is used.
   - Android: Custom Tabs (Auth Tab where available) with a verified App Link intent filter; the custom scheme is the fallback.
3. `R` = `https://www.playchess.tech/native/lichess` (universal link / App Link; critic: `www`, the apex redirects and cannot serve association files; the dev build uses `https://replay-chess-dev-replaychess007-1069.vercel.app/native/lichess`). Fallback `tech.playchess.app:/lichess` (critic: register this scheme besides `replaychess`; the server's list `NATIVE_LICHESS_REDIRECTS` has no `replaychess:` entry). The redirect URI must be byte-identical in the authorize call and the exchange.
4. Lichess returns `?code&state` or `?error=access_denied&state`. Compare `state` in constant time. Denied → the denied copy; mismatch → "The Lichess sign-in expired, so nothing was linked. Try again."
5. `POST /api/accounts/lichess/exchange {code, codeVerifier, redirectUri, context}` with Bearer and an Idempotency-Key. The **server** exchanges the code, reads `/api/account`, links, and revokes the token in a `finally`, as today. The app never sees the Lichess token.
6. 200/201 → `LinkData {account, run, onboarding}`. Onboarding → Confirm (Lichess). Settings → the card updates and toast "Lichess linked · importing your games". 409 `linked_elsewhere` / `already_linked`, 429, 502 map to the same copy as web.

Edge cases: user closes the sheet → treat as cancelled, no error, button returns to "Connect Lichess"; app killed → on the returning link restore verifier and state, if missing show the "expired" copy; signed in as another user since the start → discard; double callback → the code is single use, the second exchange answers 502, ignore it when the account is already linked.

---

## 5. Settings

### 5.1 Settings list (`DR/V4iPhoneSettings`, `W/features/settings/SettingsShell.tsx`, `summaries.ts`)

Layout: 44 pt header with 28 pt logo and serif 20 pt "ReplayChess"; scroll body padding 12/16, gap 12; H1 "Settings"; member card (64 pt, border, 44 pt avatar, display name medium, membership summary in mono 11, chevron) → own profile; one bordered list with group labels.

| Group | Row | Summary line |
|---|---|---|
| Play | Board | "Walnut · coordinates inside" |
| Play | Pieces | "ReplayChess · classic" / "· flat" |
| Play | Sounds and voice | "Volume 60%" / "Muted" |
| Play | Training (flag `train`) | "10 a day · 5 new · 08:00" |
| App | Appearance | "Match system" / "Light" / "Dark" |
| App | Notifications | "Push and email" / "Push only" / "Email only" / "Off" |
| Account | Account | masked email "r••••@gmail.com" |
| Account | Connected accounts | "Chess.com linked" / "Lichess linked" / "Both linked" / "Nothing linked" |
| Account | Membership | "Coaching · monthly" / "yearly" / "trial" / "paused" / "lifetime" / "No membership" |

Non-members see only the Account group on web. On native, also show Appearance to everyone (theme and text comfort are accessibility settings) and add two groups the stores need: **Support** (Help, Contact, Blocked players, Report a problem) and **Legal** (Privacy, Terms, Cookies and analytics, Licences), then "Sign out" and the version string "ReplayChess {version} ({build})". Tablet landscape: list and detail side by side.

Detail screen: 44 pt header with back chevron, centred 15 pt medium title, `SAVED` slot; body padding 4/16/16; groups with a mono label; rows at least 56 pt; a segmented control sits on its own line under the row label on phones (class `st`).

### 5.2 Board

Preview at top: FEN `rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10`, last move b7b5, c4 highlighted rgba(201,162,39,.42), caption "PREVIEW · {THEME} · COORDINATES {INSIDE|OUTSIDE|OFF}". It updates in the same frame as the control.

- **Theme**: 4 swatches in one radio group; note "{Name}: {note}."
- **Display**: "Coordinates" / "Files and ranks on the board" (Off, Outside, Inside); "Highlight last move"; "Show legal moves" / "Dots for moves, rings for captures"; "Board orientation" / "For games you play as Black" (Flip for Black, Always White).
- **Moving pieces**: "Move input" (Click, Drag, Both; label Click as "Tap" on native); "Premoves" / "Timed games against people only" (Off, One, Up to 3); "Always promote to a queen" / "Off: choose the piece each time"; "Tap twice to confirm a move" (drop the web note "Phones and tablets only").

### 5.3 Pieces

Preview: start position, caption "PREVIEW · {CLASSIC|FLAT} · {STANDARD|LARGE}". "Piece set": one card "ReplayChess", pill "In use". "Look and feel": "Piece shadow" / "Flat drops the lift shadow" (Classic, Flat); "Piece size" (Standard, Large); "Move animation" (Off, Fast, Normal); "Show material difference" / "Captured pieces and +N beside each player".

### 5.4 Sounds and voice

- **Volume**: "Master volume" slider 0–100 step 5, value "{n}%", ticks Off / 50 / 100; "Board sounds" / "Moves, captures, check, game end"; "Low-time tick" / "Once a second from 0:10".
- **Coach voice**: "Read coach lines aloud" / "Text appears first; the voice starts after the line is verified"; "Voice speed" 0.9× / 1× / 1.2×; fixed row "Never during timed games" / "The coach stays silent while clocks run", pill "ALWAYS ON".
- **Test**: buttons Move, Capture, Check, Low-time tick, Game end, Coach voice; the playing one shows a small wave.
- Native: board sounds use the ambient session category (respect the silent switch, mix with music); coach voice ducks other audio. The browser "Turn sound on" banner is not needed. Haptics have no preference key today; if haptics ship, keep the switch device-only or add `sound.haptics` (backend change B12).

### 5.5 Appearance

- **Theme** cards: Light "Warm paper background, dark-brown accent." (`#faf9f6` / `#3d3229`), Dark "Pure black background, white accent. The board dims to about 85%." (`#0a0a0a` / `#ffffff`), Match system "Follows your device. Right now that is {Light|Dark}."
- **Comfort**: "Dim the board in dark mode" / "Squares at about 85% so the board does not glare"; "Motion" / "Reduce turns off slides, pulses and shakes" (Match system, Reduce, Full); "Text size": replace the browser line with "Follows your device text size" and a pill "DEVICE" (Dynamic Type / font scale).
- **Language**: English; "More languages later". Do not list languages that do nothing in the store build.

### 5.6 Training (flag `train`, members)

`GET` / `PATCH /api/train/prefs` (`C/registry/train.ts:201`; critic: the `GET` did not exist when this was written, it is `01` B7 and is being added), 400 ms debounce, optimistic, rollback with a toast on error.

| Row | Field | Values |
|---|---|---|
| Positions per day | `bankDailyCap` | 5, 10, 15, 20, 25, 30 |
| New positions per day | `newPerDay` | 0, 3, 5, 10; values above the cap disabled; 400 `new_per_day_above_cap` → "Use no more than {cap}." |
| New batch arrives at | `releaseHour` | 06:00–12:00 |
| Your day starts at | `dayStartHour` | 00:00–06:00 |
| Grade for me | `autoGrade` | bool |
| Time zone | `timeZone` | IANA list; button "Use this device's zone ({zone})" |

(`C/preferences.plain.ts:130-135`.) Weakness block (flag `weakness`): chips BULLET, BLITZ, RAPID, CLASSICAL; "Look back" 3 / 6 / 12 months; "Update Profile" → `POST /api/train/weakness/recompute`; "Saved. Your weakness profile is updating."; cooldown "You can change this again in {N} minutes."

### 5.7 In-game board sheet

From a live game: bottom sheet at 60 % height, title "Board settings", line "Your clock is running." while it does; the Board controls without orientation, Pieces limited to animation and material difference, Sound limited to volume, board sounds, tick; footer "More settings are in Settings after your game." On other screens the footer is "All settings".

---

## 6. Connected accounts (`W/components/accounts/*`, `DR/V4SettingsConnected`, `V4SettingsConnectedError`)

Intro: "Linked games feed your reviews, Mistake Bank and weakness profile. Importing never posts anything." Two cards, Chess.com then Lichess.

**Linked card**: provider, status pill, handle, ratings line of the two pools with most games ("BLITZ 1032 · RAPID 1184"), status line, progress, switch "Import new games every day" / "About 3 a.m. your time" (`PATCH autoImport`), buttons "Sync now" (busy "Syncing…") and "Disconnect".

| State | Pill | Line / banner |
|---|---|---|
| linked | Linked | "Last sync {rel} · {N} games imported" / "Linked just now · …" / "Not synced yet" |
| syncing, queued | Syncing | "Importing your latest games…" and "IMPORTING 212 / 480" (or "/ …") |
| rate_limited | Paused | "{P} is limiting requests. You can sync again in {m:ss}." |
| error | Sync failed | "{P} didn’t respond. Your {N} imported games are safe; the last good sync was {rel}." + "Try again" |
| error closed | Closed | "This {P} account was closed, so new games can't be imported. Your {N} imported games are safe." |
| error not_found | Sync failed | "We couldn't find {handle} on {P}. If you renamed your account, link it again." |
| waiting | Waiting | "Importing starts when your trial begins." |
| skipped games (24 h) | Linked, warn tone | "We imported {i} of {s} games. {k} were skipped: variants, unrated or unfinished games. {m} older games are past the import limit." + "Why?" → Help, Importing |
| auto import off | Off | – |

Relative time: "just now", "1 minute ago", "{n} minutes ago", "{n} hours ago", "yesterday", "{n} days ago" (< 30), "on Oct 3" (`W/components/accounts/copy.ts:36`).

**Not linked**: title "Not linked". Chess.com: "Enter your Chess.com username. We read your public games; you never share a password.", field, "Look up profile", then the found profile and "Link". Errors: "No Chess.com player called “{x}”. Check the spelling; it is the name in your Chess.com profile link."; "This Chess.com account is closed, so its games can't be imported."; "This Chess.com account is linked to another ReplayChess account."; "You already linked a different Chess.com account. Disconnect it first."; "Chess.com didn't respond. Try again." Lichess: "Sign in on Lichess and approve read-only access to your games. You come straight back here.", "Connect Lichess", "Waiting for Lichess…"; denied "Lichess sign-in was cancelled, so nothing was linked. You can try again."; other reasons in `copy.ts:164-177`.

**Disconnect** (inline on web; use a sheet on native): "Disconnect {P}?" / "New games stop importing. Games already imported stay in your archive unless you remove them." / checkbox, off by default, "Also delete the {N} imported games and their reviews" / "Keep it", "Disconnect" (busy "Disconnecting…"). Toasts: "{P} disconnected. Imported games kept." / "… Imported games are being removed." Failure "Couldn't disconnect. Try again."

Other toasts: "Sync finished · {n} new games", "Lichess linked · importing {n} games". Failures: "Couldn't start the sync. Try again.", "Couldn't save the setting". Fallback polling of `GET /api/accounts` while a run is active and the socket is down: 3, 3, 5, then 10 s, for 10 min.

---

## 7. Notifications (`W/features/notifications/*`, `DR/V4SettingsNotifications`, `DR/V3NotifPrompt`)

Members only on web (`W/app/(app)/settings/gate.ts:20-25`). Keys are in section 2.2 (`notifications.*`). The web transport is Web Push only: the native apps cannot receive anything until **B2** ships. Build the screen against B2.

### 7.1 Endpoints (`C/registry/account.ts:332-415`)

| Call | Auth, limit | Shape |
|---|---|---|
| `GET /api/me/push-subscriptions` | user | `{items[]}`, at most 20 devices (`W/lib/notify/subscriptions.server.ts:13`); items carry `endpointHash` (first 16 hex of SHA-256 of the endpoint), never the endpoint |
| `POST /api/me/push-subscriptions` | user, 10 / h | today `{endpoint (https), keys{p256dh,auth}, platform: web\|ios_pwa\|android\|desktop, userAgent? <=200, oldEndpoint?}`, body <= 4,096 B; upsert by endpoint; 201 `{id, nextReminderAt: string\|null}`. Browser devices only. The apps use `POST /api/me/push-devices` (critic: `10` §9.5) |
| `DELETE /api/me/push-subscriptions/{id}` | owner | 204 |
| `POST /api/me/push-subscriptions/{id}/test` | owner, 5 / h | 202 `{notificationId}`; 409 `conflict` = the registration is gone, register again |
| `POST /api/push/clicked` | public | `{id, sig}` from the payload, 204. Call it when the user opens a notification |

Payload (`C/notifications.ts`): `{v:1, id, kind, title <=80, body <=240, url (same-origin path), sig, tag?}`. `url` is a web path: route it through the deep-link table of section 1. Kinds: `CHALLENGE, TOURNAMENT_STARTING, TOURNAMENT_NEW, REVIEW_READY, MISTAKES_DUE, WEEKLY_PROGRESS, IMPORT_DONE, TRIAL_ENDING, PAYMENT_FAILED, PRODUCT_NEWS, ACCOUNT, TEST`. Android: one notification channel per kind; `tag` maps to the notification tag / APNs collapse id.

### 7.2 Screen, top to bottom

1. **Push banner.** Web copy names the browser; use the native column.

| State | Web copy | Native copy and actions |
|---|---|---|
| off / not asked | "Push is off on this device. Turn it on to hear when a challenge or tournament starts." | same; [Enable push] |
| asking | "Your browser is asking for permission. Choose Allow in its prompt." | "Waiting for your answer…" + spinner |
| enabled (good tone) | "Push is on for this browser. Other devices keep their own setting." | "Push is on for this device. Other devices keep their own setting."; [Turn off] [Send a test] |
| test limited | "Try again in m:ss" on the button | same |
| denied (warn tone) | "Your browser blocked notifications for ReplayChess. …" | "Notifications are off for ReplayChess in your phone's settings."; [Open settings]; re-read the OS permission on every foreground |
| unsupported | "This browser can't receive push. Email still works." | Android without Play services: "This device can't receive push. Email still works." |

   Test toast: "Test sent. It should arrive in a few seconds." "Turn off" deletes the registration and stores a local `pushOffHere` flag, so the silent re-register at launch does not switch it back on. The web `ios_install` state and Install row do not exist on native.

2. **Time-zone banner**: "Your device is in {device}. Reminders use {stored}." [Keep] (hides this pair for 30 days) [Use {device}] → `PATCH /api/train/prefs {timeZone}`. Not shown while the stored zone is `UTC` or when the two zones are aliases.

3. **Channel table.** Header row (mono label) "Notify me about / Push / Email"; grid `1fr 64 64`, rows 56 pt.

| Channel key | Title | Subtitle | Shown |
|---|---|---|---|
| challenge | Challenges from friends | When a friend accepts your challenge link | always |
| tournament_start | Tournament starting | Five minutes before a tournament you joined | flag `tournaments-v3` |
| review_ready | Your review is ready | The coach finished a long game | always |
| mistakes_due | Mistakes due today | At your reminder time | always |
| weekly_progress | Weekly progress | Sunday summary of your games | always |
| product_news | Product news | New legends and features, about once a month | always |

   `tournament_new` ("New tournaments" / "When a new arena is announced") exists as a key and is never shown. While push is not enabled on this device, Push switches read off and are disabled at 45 % opacity; the stored values do not change. Accessibility names: "{row} by push", "{row} by email".

4. **Daily training reminder.** "Remind me at" / "Only when you have mistakes due": 08:00, 13:00, 19:00, 21:30. Below: "In {zone} · Change" → Settings > Training. "Quiet hours" / "22:00 to 08:00, nothing but tournament starts" switch.

### 7.3 Pre-prompt sheet (never call the OS prompt without it)

Title "Get a Nudge When Mistakes Are Due". Text (native wording) "One reminder a day at most, plus the things you pick. Your phone asks for permission next." Preview card "ReplayChess · {time}" / "6 mistakes are due. About 4 minutes." Toggles: "Daily training reminder" / "Every day at {time}"; "Challenges from friends" / "When someone sends you a link"; "Tournament starts" / "5 minutes before an event you joined" (flag). Buttons [Not now] [Turn on].

- Granted: register the device, then write `mistakes_due.push`, `challenge.push`, `tournament_start.push` from the toggles. Toast "Reminders are on. Next one today at 19:00." or "… tomorrow at …" from `nextReminderAt`; without it "Push is on for this device." Toast action "Change" → this screen.
- Registration failed: "Push couldn't be turned on. Try again in a moment."
- Denied: title "Notifications Are Blocked", [Open settings] [Done].
- When it opens by itself (`W/features/notifications/auto-prompt.ts`): after a finished review or after a mistake is banked, once per device, only while the OS permission is undetermined and no "Not now" in the last 30 days. After creating a challenge: whenever still undetermined. Never at first launch, never during onboarding before Done.

---

## 8. Account (`W/features/account/*`, `DR/V4SettingsAccount`, `DR/V4DeleteAccount`; available to every signed-in user)

Groups in order: **Sign-in** (Email, Password, Google), **Identity** (Username, Display name and photo, Who can see your games), **Privacy** (Cookie settings), **Your data** (Download your data, Delete account).

### 8.1 Step-up verification (shared)

Clerk refuses sensitive calls (email, password) with `session_reverification_required`, and `DELETE /api/me` answers 403 `reverification_required` unless Clerk's `strict` check passes (second factor or first factor within 10 minutes; `W/lib/services/account-deletion.ts:552-566`). Run the flow of `W/components/auth/step-up-flow.ts`: `session.startVerification({level})`, then the account's own factors in the order email code, phone code, password; then `totp`, `backup_code` as second factor. **After success force a fresh session token (skip the token cache) before retrying**, because the server reads the claim in the token.

Copy (`step-up-flow.ts:183-275`): title "Confirm It's You"; "To {action}, confirm it's you."; "We sent a 6-digit code to {to}."; "Enter the 6-digit code from your authenticator app."; "Enter one of your backup codes."; "Enter your password."; fields "Code" / "Password"; [Confirm] ("Checking…") [Cancel] "Send a New Code" "Use Another Method". Errors: "That code isn't right. Check it and try again." / "That password isn't right." / "That code has expired. Send a new one." / "Too many tries. Wait a minute and try again." / "We couldn't confirm it's you. Try again." / no factor: "This account has no way to confirm it here. Sign out and sign in again, then try once more." Closed: "You didn't confirm it's you, so nothing changed."

### 8.2 Sign-in group

- **Email**: masked "r••••@gmail.com", [Change]. Field "New email address", [Send code] → Clerk `createEmailAddress` + `prepareVerification(email_code)`. "We sent a 6-digit code to {email}. Your old address keeps working until you confirm." Field "Verification code" (6 digits, one-time-code autofill), [Confirm], "Resend in 0:45" then "Resend". Then `attemptVerification` → `user.update({primaryEmailAddressId})` → delete the old address (best effort). The database follows through Clerk's webhook: refetch `/api/me` after `profile:updated` or 3 s. Errors: "Enter an email address like name@example.com." / "That email is already used by another account." / "That is already your email." / "That code didn't work. Check it or resend." / "Couldn't change your email. Try again." Toast "Email changed to {masked}".
- **Password**: "Signs you in with your email address", or "Not set. You sign in with Google.", or "Not set. You sign in with a code we email you." [Change password] / [Set a password] → sheet: "Current password" (only when one exists), "New password" (hint "At least 8 characters. Signing in elsewhere ends on your other devices."), "Repeat the new password", [Save password] → `updatePassword({currentPassword?, newPassword, signOutOfOtherSessions:true})`. Errors: "Use at least 8 characters." / "The two passwords don't match." / "That isn't your current password." / "Choose a stronger password: that one has appeared in a data breach or is too common." / "Couldn't save your password. Try again." Toast "Password saved".
- **Google**: "Signed in with {masked}", tag "Connected". If Sign in with Apple is added (owner decision 4), add an identical "Apple" row.

### 8.3 Identity group

**Username**: "playchess.tech/@{u} · you can change it once every 30 days", or "Pick a handle for playchess.tech/@you" when null. [Change] opens the field "New username" with an "@" prefix (accept a typed "@" and strip it).

- Rule `^[A-Za-z0-9][A-Za-z0-9_]{2,19}$`, case-insensitive uniqueness (`C/profile.rules.ts`). Availability: `GET /api/usernames/availability?u=` after 300 ms of no typing, 30 / 60 s. Save: `PATCH /api/me/username {username}`, 5 / h.
- Hints: "3–20 letters, numbers or underscores", "Checking…", "Available", "Taken", "Taken. Try {s}.", "Reserved", "That is your username now.", "You can change it again on {9 Nov}".
- Save errors: 409 "Couldn't update your username. That name was taken a moment ago."; 403 `cooldown` with `details.until` → the "again on" hint; else "Couldn't update your username. Try again." Toast "Username changed to @{u}". Old handles redirect (308) for 90 days (`USERNAME_HISTORY_DAYS`).

**Display name and photo**: "{displayName} · {username}", [Edit profile] → section 10.7. **Who can see your games** / "Private keeps your name and rating visible": segmented "Everyone" (`PUBLIC`) | "Only me" (`PRIVATE`) → `PATCH /api/me/profile {visibility}`, optimistic; failure "Couldn't change who can see your games. Try again."

### 8.4 Privacy and data

**Cookie settings** / "Choose which analytics and replay cookies we may use." [Open]. Native: "Analytics and error replay" (section 13).

**Download your data** ("Games as PGN, reviews and settings as JSON"): [Request export] → `POST /api/me/export` + Idempotency-Key. States: "Preparing a ZIP of your games (PGN) and settings. We will email a link within an hour."; "Your export is ready · Download (expires {date})"; "You can request another export on {date}" (24 h cooldown, file kept 7 days); prefixes "Your last export didn't finish." / "Your last export expired."; error "Couldn't request the export. Try again." Fallback polling of `GET /api/me/export` with the socket down: 10 s six times, then 30 s, for 30 min. [Download] → `GET /api/me/export/download` (20 / h) answers **302 to a presigned URL valid 10 minutes: read `Location` yourself and fetch it without the Authorization header**, then open the share sheet with the ZIP.

### 8.5 Delete account

Row "Delete account" / "Removes your games, Mistake Bank and linked accounts" (danger colour). Opens a full-height sheet; `GET /api/me/deletion-preview` fresh on every open → `{username, emailMasked, counts{games,mistakes,linkedAccounts}, membership{active,inTrial,periodEnd}, blockers[]}` (`C/account.ts:79-86`).

- Eyebrow "Can't be undone"; title "Delete your account?"; "This deletes {u} and everything in it:" with "{n} games and their coach reviews", "{n} positions in your Mistake Bank and your weakness profile", "Links to Chess.com and Lichess (your accounts there are untouched)".
- Membership banner. Active: "Your membership is active. Deleting cancels it now. Paid in the last 15 days? Ask hello@playchess.tech for a refund first." Trial: "Your trial ends now and you won't be charged." **For a store subscription both sentences are false**: the server cannot cancel App Store or Play subscriptions. Native copy: "Your membership is billed by the {App Store|Google Play}. Deleting your account does not cancel it. Cancel it there first." with [Manage subscription] (needs B9 to know the origin).
- Blockers (delete button hidden): `in_game` "Finish or resign your game first."; `last_admin` "You are the last admin. Make someone else an admin first."; `hosting_tournament` "You host an upcoming tournament. Cancel it or hand it over first."
- [Download your data first]. Field "Type {username} to confirm", exact and case-sensitive, autocorrect and capitalisation off. Hints: "Case-sensitive, exactly as shown." / "Doesn't match yet. It is case-sensitive." / "Matches. The button is now active."
- [Keep my account] [Delete account] ("Deleting…" / "Try again") → `DELETE /api/me {confirm}`, client timeout 35 s, 5 / h. 403 `reverification_required` → step-up, then retry once. 409 blocker or 400 `confirm_mismatch` → refetch the preview. Other failure: "Something went wrong and nothing was deleted. Try again, or contact support." Load failure: "Couldn't load what your account holds. Try again."
- Done: "Account deleted" / "Your account is deleted. We have emailed a confirmation to {masked}. Backups clear within 30 days." for 2 s; unregister push, wipe local caches and secure storage, sign out, show the welcome screen.

This satisfies App Store 5.1.1(v) (deletion inside the app). Google Play also needs a public URL: see owner decision 8.

---

## 9. Membership (`W/features/membership/*`, `DR/V4iPhoneMembership`, `DR/V4AndroidMembership`)

The purchase and store design belongs to the billing analysis. This section fixes the screen and what the API already gives.

### 9.1 Endpoints (`C/registry/account.ts:548-686`; auth user; billing actions 10 / 60 s)

`GET /api/billing/membership` → `MembershipView`; `GET /api/billing/details` → `{card|null, invoices[<=12], degraded}`; `GET /api/billing/invoices/{paymentId}`; `POST /api/billing/portal {returnPath?}` → `{url}`; `POST /api/subscription/change-plan {plan: monthly|yearly}`, `/change-plan/preview`, `DELETE /change-plan`; `POST /api/subscription/cancel {feedback, comment? <=1000, offerShown}`; `/resume {what?: cancellation|pause}`; `/pause {months:1}`; `/payment-method {}` → `{paymentLink, expiresOn}`.

`MembershipView` (`C/billing.ts:183-219`): `state` (`active, active_yearly, trial, trial_cancelled, cancelling, switching, past_due, lifetime, expired, free, paused`), `plan{key monthly|yearly|lifetime, name, priceCents, currency USD, interval}`, `periodEnd`, `cancelAtPeriodEnd`, `cancelledAt`, `trial{active,used,startedAt,endsAt,day,daysLeft}`, `scheduledChange{planKey,effectiveAt}`, `pause{phase scheduled|active, from, until}`, `payment{lastFailedAt,reason,nextRetryAt}`, `actions{switchTo[], cancel, resume, keepYearly, pause, cancelPause, resumeNow, updatePayment, portal, renew, startTrial}`, `notes[admin_no_membership|paywall_off]`, `summary` (the settings list line), `freshness`. **Render buttons from `actions` only.** There is no field that says where the membership was bought (B9).

### 9.2 Layout (board)

Detail screen as section 5.1. Column gap 14, padding-top 8. Cards are white, 1 px border.

1. **Your plan** card, gap 14: mono label "Your plan", serif 32 title, 16 pt line, 14 pt soft sub, state pill top right (`good`, `warn`, `bad`). Trial: 4 pt progress bar and mono 11 strip "DAY 3 OF 7 · FIRST CHARGE 21 OCT". Past due: warn banner. Then action buttons, wrapping, gap 8.
2. **Included** card: one column of 28 pt rows. Title "Included in your membership" (check icons), or "Your membership includes" (plus icons) for `free` and `expired`. Rows: "Analysis of your Chess.com and Lichess games", "Your Weakness Profile and recurring mistakes", "Daily puzzles built from your mistakes", "Coach questions (fair use), lessons and tournaments".
3. **Billing** card (web purchases only): "Billing" + "Manage billing"; card row "Visa ending 4242 · expires 08/27" / "Card on file with our payment provider" (or "No card on file yet"); invoice rows (date, description, amount, pill Paid / Failed / No charge / Refunded), "No invoices yet"; `degraded`: "Billing details are taking a while."

| State | Title | Line | Sub |
|---|---|---|---|
| active | Coaching | $5 a month | Renews on 12 Nov 2026 |
| active_yearly | Coaching · yearly | $50 a year | Renews on … |
| lifetime | Coaching · lifetime | Paid once · yours for life | No renewals, nothing more to pay. |
| trial | Trial · {N} days left | first charge $5 on {d} | Cancel before {d} and you won't be charged. One free trial per person. |
| trial_cancelled | Your trial ends on {d} | You won't be charged. Everything works until then. | – |
| cancelling | Ends on {d} | You cancelled on {d}. Everything stays until then; nothing more is charged. | – |
| switching | $50 a year until {d} | Then $5 a month. The switch happens at renewal. | – |
| past_due | Payment issue | Access until {d} while we retry | banner "Your card was declined on {d}. We will retry on {d}. You keep your membership until {d}." |
| paused | Paused until {d} | No charge in {month}. Everything resumes on {d}. | scheduled: "Pause starts {d} · resumes {d}" |
| expired | Ended on {d} | Your games, reviews and Mistake Bank are all still here | – |
| free | No membership | Your free trial has been used / Checkout not finished | Start your 7-day free trial to analyse your games |

Loading: two skeleton cards. Error banner (bad): "Couldn't load your membership. Request failed. Your plan is not affected." [Try again]. Admin note "Admin access doesn't need a membership".

Action labels: "Switch to yearly · save 17%", "Switch to monthly", "Keep my trial", "Resume membership", "Keep yearly", "Update payment", "Get support", "Cancel pause", "Resume now", "Renew · $5 a month", "Billing history", "Start 7-day free trial", "See what's included", "Get lifetime", "Manage billing", "Cancel membership" / "Cancel trial". Toasts: "Trial kept. First charge…", "Membership resumed. Renews {d}.", "You stay on yearly", "Pause cancelled. Renews {d}.".

### 9.3 Cancel and switch sheets (web-bought memberships only)

Cancel (`copy.ts` `CANCEL`, `cancelTitle`): step 1 "Before you cancel" / "Cancel your trial?" with offers "Pause for a month" [Pause instead] and "Yearly at $4.17 a month" [Switch to yearly]; step 2 "Cancel membership" / "Cancel your trial", "What is the main reason?" (required): "Too expensive", "Missing features I need", "Switched to another service", "I don't use it enough", "Customer service", "Quality was not what I expected", "Too complicated", "Other" (API values in the same order: `too_expensive, missing_features, switched_service, unused, customer_service, low_quality, too_complex, other`); "Anything we should know?" (optional, "What would have kept you?"); [Keep Membership] [Confirm cancel]; done "Membership cancelled" / "Trial cancelled". Error "Request failed. You are still a member and nothing changed." Send `offerShown` = `pause|yearly|both|none`. Pause 409 texts are in `PAUSE_ERRORS`. Switch plan copy is in `SWITCH` and the `switch*` functions of the same file (from line 352): take the strings from there.

**Store-bought memberships**: hide every card, invoice, portal, pause, cancel and switch control and show one button "Manage subscription" that opens the store's subscription screen, plus "Restore purchases". **Web-bought memberships on iOS**: show the state as read-only text; whether "Manage billing" may open the web portal is owner decision 1.

---

## 10. Profile (`W/features/profile/*`, `W/features/profile-edit/*`)

### 10.1 Data

| Screen | Calls |
|---|---|
| Own | **B4** `GET /api/me/profile/overview` → `PlayerPublic`. Today the own body is built only inside the web page (`W/app/(app)/u/[username]/page.tsx` → `loadOwnProfile`, `W/lib/data/players.ts:540`); the public route leaves out imported games and strengths and is `limited` for a private user. Tabs: `GET /api/me/rating-history?pool`, `/api/me/stats?pool`, `/api/me/milestones`, `/api/me/games` |
| Other | `GET /api/players/{u}` → `PlayerPublic` (public, CDN 60 s + stale-while-revalidate 300 s; 308 to the current handle; 404) and, signed in, `GET /api/players/{u}/me` → `PlayerViewer` (120 / 60 s). Tabs: `/api/players/{u}/rating-history?pool`, `/stats?pool`, `/milestones`, `/games` |

- `PlayerPublic` (`C/players.ts`): `player{username, displayName, avatarUrl, initials, bio, countryCode, joinedAt, visibility, ratings{pool:{rating,peak,games,provisional}}, gamesTotal, gamesImported?, linked[{provider,username,rating}], ref}`, `access: full|limited`, `overview{defaultPool, ratingHistory, recentGames[<=6], strengths{costsMost,clock,strength,href}|null, strengthsProgress{analysed,needed:20}, milestones[<=4]}|null`, `states{newUser,notLinked}`.
- `PlayerViewer`: `relation: self|member|non_member`, `access`, `canChallenge`, `blocked` (only the viewer's own block), `presenceTicket|null`, `h2h{w,d,l,recent[<=5],last{gameRef,summary,playedAt,href}}|null`. **When `me.access` is `limited` and the public body is `full`, render the private layout**: that is how a block by the other player looks, and it must never be named.
- `GET /api/players/{u}/games`: `result=win|loss|draw`, `pool`, `legend=1`, `q` (2–40), `cursor`, `limit` 0–30 (default 30); meta `{nextCursor, total?}`; at most 10 pages.
- `GET /api/me/games` (`C/registry/archive.ts:15`): the same plus `src=replay,chesscom,lichess`; meta `filteredTotal`, `counts{all, replay?, …}`, `nextCursor`. Members only, or lapsed members when flag `review-lapsed-read` is on; anyone else falls back to the public games route.
- Cache: overview and stats as fetched, milestones 10 min. The CDN can serve a public body up to about 6 minutes old after a block or visibility change: always trust `/me` over the public body.

`GameRowDTO` (`C/games.ts:291`): `ref, color, result, opponent{name,rating,kind,provisional?}, headline<=80|null, opening|null, positionTitle|null, tc{label,timeClass}, playedAt, playedAtLabel, ratingDelta|null, source, finalFen, analysisStatus, momentsCount 0–3, accuracy|null, hasComparison`. Row line 2 = `headline ?? positionTitle ?? opening.name ?? tc.label`.

### 10.2 Phone layout (`DR/V4iPhoneProfile`, `DR/V4AndroidProfile`)

- Header 44 (Android 48): 28 logo, serif 20 "ReplayChess", gear 44 × 44 → Settings. Pushed players show a back chevron instead of the logo and a ⋯ button.
- Identity row, padding 6/16/10, gap 12: avatar 56, serif 28 name, mono 11 meta "BLITZ 1184 · 412 GAMES · CHESS.COM", edit pencil 44 × 44 (own only).
- Tabs, equal width, 13 pt, min-height 40, active 2 pt accent underline: Overview, Games, Stats, Milestones. Tab body padding 0/16/10, gap 10. Swipe between tabs is allowed; the board thumbnails are not interactive.
- Own meta counts imported games ("… GAMES INCL. IMPORTED" when `gamesImported > 0`). A provisional rating ends in "?".
- Pull to refresh on every tab.

Header extras: "Online now" (+ " · playing {activity.label}"); linked tags "Chess.com · {username}"; own and unlinked: "Link Chess.com or Lichess" → section 6.

| Viewer | Buttons | ⋯ menu |
|---|---|---|
| Own | Edit profile | Copy profile link (toast "Profile link copied"; on native use the share sheet with `https://www.playchess.tech/@{u}`; critic: `www`), See it as others do, Settings, Membership |
| Member | Challenge (only `canChallenge`) → Play > Friend with the opponent preset; Watch live when `activity.spectatable` → `/game/{gameRef}` as spectator | Share profile link, Report player, Block / Unblock |
| Non-member | Start 7-day free trial | the same menu (Report needs B6) |
| Guest | Sign in, Start coaching | Share profile link |

### 10.3 Overview

- **Rating card** (padding 12/14): rating mono 28, "PEAK n · 90 DAYS +38" (−12, ±0), segmented Bullet / Blitz / Rapid (plus the current other pool) 34 high, 12 pt; chart 104 high, 1.75 stroke, 6 % area fill, dot on the peak. Points at the same instant: keep the later one. Fewer than 2 points or `newUser`: ghost curve with "Play 5 rated games to see your rating trend". Accessibility label = `series.aria`.
- Primary button "See weakness profile" 48 high (own, members, flag `weakness`).
- "Recent games" + "All {n} games": rows 56 high, grid `44 / 1fr / 52`, mini board 44 of `finalFen` from the player's side, opponent + rating, 12 pt second line, result tag + rating delta. Empty: "No games yet" / "Your games appear here after you play or import them." [Play a game] [Import from Chess.com].
- Strengths card: "Costs you most:", "Under 2 minutes:", "Strength:". Below 20 analysed games: "After 20 analysed games the coach tells you what costs you points. {n} / 20 so far."
- `notLinked`: "Bring your history" / "Link Chess.com or Lichess and the coach reads every game you have played there." [Link an account].
- Other player, member: "You vs {name}" "3 Wins 1 Draw 2 Losses", `h2h.last.summary`, "Review your last game together"; none: "You haven't played each other yet."

### 10.4 Games tab

- Board: only the result filter, full width: All / Wins / Losses / Draws, and "{shown} of {total}". The web desktop also has search (≥ 2 characters, 250 ms), source chips, "Legend positions only" and bulk select. On native put them behind a filter button in a sheet: apply with "Show {n} games" (live count: same query with `limit=0`).
- Rows as in 10.3. Tap: own → `/review/{ref}`, other → `/game/{ref}`, guest → sign in.
- Bulk (own, member): long-press or "Select"; "{n} selected"; "Send to coach review" (≤ 50, `POST /api/me/games/review-batch` + key, 10 / h) → "{n} games sent for review" / "Those games are already reviewed." / "Couldn't send the games for review. Try again."; rows show "Queued" at once. "Export PGN" (≤ 500 refs, `GET /api/me/games/export.pgn`, 20 / h) → share sheet. "Clear", "Done".
- Infinite scroll; "Couldn't load more games." [Retry]. Filtered empty: "No games match" / "Clear a filter to see more games." [Clear filters].

### 10.5 Stats and Milestones

**Stats** ("{Pool} · last 90 days" + pool segments): `statLine`; four tiles Games, Won (#4f6b3a), Drawn, Lost (#a3412e); "Accuracy by phase": Opening, Middlegame, Endgame, grid `96 / 1fr / 56`, bar 8 high with an ochre tick at the band value, legend "Ochre tick: average for {label}."; pending "Analysing {n} games…"; no value "—"; highlights, rows 44: "Highest rating", "Best win" ({opponent} {rating}, → game), "Best win streak", "Average opponent"; tablets also "Your score with each colour: wins plus half the draws." `enough=false` (< 5 games): "Play 5 rated games to see your stats." Error in any tab: "Couldn't load this tab." [Try again].

**Milestones** (`MilestonesData{achieved[<=100], next[<=20]}`): rows 68 with a 56 mini board, newest first with the date; then goals "Next · {progress} / {target}" with a progress bar and the picture at 45 % opacity. Tap opens `href` when present. Empty: "Your first milestones appear after your first reviewed game."

### 10.6 Private, guest, not found, loading

- **Private** (`access: limited`): "This profile is private" / "{name} shares only their name and rating. Games, stats and milestones are hidden." No tabs. [Challenge {name}] only with `canChallenge`; guests get the trial button.
- **Guest** card under a public profile: "Play {u} from a legend position" / "ReplayChess coaches you from your own games. Start coaching to challenge {u} and keep your history." [Start 7-day free trial] [I have an account].
- **404**: "No player called {u}" / "Check the spelling, or search for the player. Usernames are not case-sensitive." Search field prefilled with the first 2–4 characters; up to 5 suggestions from `GET /api/me/players/search?q&limit=5` (signed in, 30 / 60 s) or `GET /api/players/search` (30 / 60 s by IP).
- **Loading**: skeleton of the identity row, tabs and rating card.
- **Presence**: emit `presence:watch {targets:[{userRef, ticket}]}` (ack `{ok, states}`), listen to `presence:state {userRef, online, activity{label,gameRef,spectatable}}`, `presence:unwatch {userRefs}` on leave. Tickets last 10 minutes: refetch `/me` after 9. No ticket (private, blocked, non-member) → never watch. Socket down → hide the status.

### 10.7 Edit profile (`DR/V4ProfileEdit`; states default, dirty, invalid, uploading, upload_error, saving, saved, error)

`GET /api/me/profile` → `MyProfile {username, displayName, initials, bio, countryCode, visibility, avatarUrl, headlineRating, usernameChangeableAt}`; save `PATCH /api/me/profile` with **changed fields only** (strict body, empty body refused, 30 / 60 s): `{displayName?, bio?|null, countryCode?|null, visibility?, avatar?: {kind:"upload",key} | {kind:"initials"}}`.

| Field | Rule (`C/profile.rules.ts`) | Hint / errors |
|---|---|---|
| Photo | see below | "PNG or JPG, square works best, up to 2 MB."; [Upload photo] [Use initials] |
| Display name | 3–24 after NFC, trim, single spaces; letters, numbers, space, dot, dash | "Shown on your profile and next to your clock. {n} / 24"; "Use at least 3 characters." / "Use 24 characters or fewer." / "Letters, numbers, spaces, dots and dashes only." |
| Username | read only | "Your profile link: playchess.tech/@{u} · Change in Account settings" |
| Bio | ≤ 160, line breaks become spaces, `BIO_LINK_RE` refuses links and emails | "A line about how you play. No links. {n} / 160"; "Keep it to 160 characters." / "No links in your bio." |
| Country | ISO 3166-1 alpha-2 | "Not shown" + localised, sorted names |
| Who can see your games | PUBLIC / PRIVATE | Everyone / Only me |

Previews: "How others see you" and "Your clock chip in a game". Without a username show the banner "Pick your profile link first." → Account settings. Footer: [Cancel] [Save] and the status line: "No changes yet." / "You have unsaved changes." / "Fix the highlighted fields to save." / "Uploading your photo." / "Saving…" / "All changes saved." / "Couldn't save your changes. Nothing was lost." Toast "Profile saved" with "View profile". Leaving dirty (back gesture included): "Leave without saving?" / "Your changes will be lost." [Keep editing] [Leave]. Validate a field only after it changed, so old names that break the rule still save.

**Avatar**: system photo picker (no photo-library permission) and camera (camera permission). Decode anything the OS can (HEIC too), centre-crop with a square crop UI, scale to 256 × 256, encode WebP quality 0.86 or JPEG 0.88. `POST /api/me/avatar/upload-url {contentType: image/webp|image/png|image/jpeg, bytes: 1..2097152}` (10 / h) → `{uploadUrl, method:"PUT", headers, key, publicUrl, expiresAt}` (5 min). PUT the bytes with exactly those `headers` (signed, includes the content length) and no Authorization. Then send `avatar:{kind:"upload",key}` with Save. Progress "UPLOADING {n}%". Errors "Use a PNG or JPG." / "That file is {x} MB. Use a PNG or JPG under 2 MB." / "Upload failed. Try again." Strip EXIF (the re-encode does it). Render only first-party `avatarUrl` or initials, never Chess.com or Lichess avatars.

### 10.8 Block, report, and the store rules for user content

**Block**: `POST /api/me/blocks {username}`, `DELETE /api/me/blocks/{username}` (30 / h, `C/registry/account.ts:420-445`). Confirm on native, then optimistic. Toasts "{name} blocked. They can't challenge you or be paired with you." [Undo] / "{name} unblocked." / "Couldn't update the block. Try again." After a block hide Challenge, head-to-head and presence, and drop open challenges from that player from the local list. The blocked player is never told. **Blocked players** screen (new, Settings > Support): needs **B5**.

**Report**: `POST /api/reports` + Idempotency-Key. Sheet "Report {name}"; Reason: Cheating `cheating`, Abuse `abuse`, Inappropriate name `inappropriate_name`, Other `other`; "Note (optional)" ≤ 500; "Game (optional)" from `h2h.recent`, "No game" (hidden for inappropriate name); [Cancel] [Send report]. Body `{targetType:"user", targetRef, reason, note?}`, or with a game `{targetType:"game", targetRef: gameRef, reportedUserRef, reason, note?}` (`C/reports.ts`; `inappropriate_name` is not allowed for a game). 201 new, 200 `duplicate:true` within 24 h: both show "Thanks. We review every report." 429 "Too many reports. Try again in {n} min." (5 / 60 s, 20 / day). Else "Couldn't send the report. Try again." Offer "Block {name}" after a sent report. Reports appear in the existing admin queue (`W/app/admin/reports/page.tsx`).

**What user content exists**: username, display name, bio, avatar, and content reports on puzzles. There is no player-to-player chat. Filters today: blocked and reserved words for usernames only (`W/lib/profile/blocked-words.ts`, `reserved.ts`); display names and bios are not filtered. App Store 1.2 and Google Play's user-content policy ask for: a filter, a report mechanism, blocking, a published contact, and terms that ban abusive content. Gaps: B5, B6, B13, and the empty terms clause (owner decision 5).

---

## 11. Help, contact, legal

Entry: Settings > Support and Settings > Legal, plus every "Contact support" / "Why?" link in this file.

### 11.1 Help (`W/content/help.ts`, `W/app/(marketing)/help/_components/*`, `DR/V3Help`)

The content is a typed module, not an API. Three ways to ship it, in order of preference: (a) **B14** `GET /api/help` so answers change without an app release; (b) generate a JSON file from `content/help.ts` at build time and bundle it; (c) open `https://playchess.tech/help` in the in-app browser. Until B14 exists use (b) with the web link as fallback.

- Search field, placeholder "Search, e.g. “import games”"; live count "{n} answers" / "1 answer" / "No answers".
- Topics: Getting started ("Linking Chess.com, importing, pricing"), Training ("Puzzles, patterns, time controls"), Coach & review ("Verified lines, grades, Mistake Bank"), Billing ("Prices, cancelling, payments"), Account ("Password, email, connected accounts"). Phone: a horizontally scrolling chip row above an accordion.
- No results: "No answers for “{q}”." / "Try fewer words, or ask us directly." [Contact Support] (topic other). "Still stuck?" "We answer within one working day." [Contact Support]. "Popular articles": How We Grade Moves, What’s Included, Link Chess.com.
- Deep links `#<topic>` and `#<answer id>` (for example `fair-use`, `importing-time`, `delete-account`) must open the topic and expand the answer.
- Answer links with web paths go through the deep-link table; `/pricing` must not open the web checkout from inside the iOS app unless owner decision 1 allows it.
- **Three answers are wrong or web-only today** and must be corrected before they are shown in the app: `delete-account` says "If you have an active membership, cancel it first" while the delete sheet cancels it (and a store subscription must be cancelled in the store); `change-email` says "We send a confirmation link" while the product sends a 6-digit code; the billing answers describe web cancellation (`W/content/help.ts:225-262`, `:189-222`). See B14.

### 11.2 Contact (`W/app/(marketing)/contact/_components/*`, `W/lib/support/contact-rules.ts`, `DR/V3Contact`)

"Contact" / "Questions about your games, billing or the coach. We reply within one working day." Rows Email hello@playchess.tech (mail composer), Billing, Help center. Form: Name (≤ 120), Email (≤ 254, prefilled for signed-in users), Topic (Billing and membership `billing`, Importing games `importing`, The coach `coach`, A bug `bug`, Something else `other`), Message (10–5,000), [Send Message] ("Sending…").

- `POST /api/contact` + Idempotency-Key, body `{name, email, topic, message, context?: {path: "/app/{screen}", ref?}}`; never send `website` (the honeypot). 202 `{reference:"RC-20418"}`. Keep one key per draft until a definite answer; keep the draft locally.
- Field errors: "Enter your name." / "Enter a valid email address." / "Write at least 10 characters." / "Keep it under 5,000 characters."
- Sent: "Thanks. We'll reply to {email}." / "Usually within one working day. Reference #RC-…." [Send Another]
- Failed: "Your message didn't send. Check your connection and try again; nothing was lost." 429 (2 / 60 s and 5 / h by IP, 3 / h by address): "You've sent a few messages already. We'll get back to you; if it's urgent email hello@playchess.tech."
- **Blocked today**: the route calls Vercel BotID, whose challenge only runs in a browser, so on Vercel an app request can be judged a bot and answered 403 (`W/app/api/contact/route.ts:43-47`, `W/lib/support/contact-deps.server.ts:19-23`). Needs B7. Until then use the mail composer.
- For topic `bug` append app version, OS version and device model as a visible, removable line in the message.

### 11.3 Legal

Rows: Privacy (`/privacy`), Terms (`/terms`), Cookies and analytics (`/cookies`), Licences. Open the first three in the in-app browser so they are always current. Licences must be a native screen: the web page (`W/content/legal/licenses.ts`) lists web packages; add the native libraries, Stockfish (GPL, if an engine is bundled) and the piece sets. Terms and Privacy links must also be on the sign-up screen, the Plan step and the store listing.

`W/content/legal/terms.ts` and `privacy.ts` still render **owner placeholders**: legal entity (terms:31), age and eligibility (terms:42), acceptable use (terms:78), content licence (terms:86), suspension (terms:95), liability and governing law (terms:101), regulator rights (privacy:116). The apps cannot be submitted with these (owner decision 5).

---

## 12. System notices and maintenance (`W/lib/system/notice.ts`, `useSystemNotice.ts`, `components/system/*`)

**Source.** `GET /api/system/notice` → `{notice: SystemNoticeV1|null}` (public, CDN 30 s): `{v:1, id, mode: scheduled|active|resolved, startsAt, endsAt, message<=200, affects: (all|online|coach|import)[], statusUrl?}`. Fetch at launch; on foreground when older than 5 min; on socket reconnect (not on the first hello). Socket `system:notice` replaces the cached value, `null` clears it. Any 503 with code `maintenance` carries `details {retryAt, notice}` and `Retry-After` (≥ 60 s): write the notice to the cache and stop automatic retries until `retryAt`. Drop anything malformed (`noticeOf`), and a `resolved` notice 10 minutes after its `endsAt`.

**Banner** (one line under the header on tab roots and pushed screens, never over a live game):

| Kind | When | Tone | Text | Dismiss |
|---|---|---|---|---|
| scheduled | starts within 24 h | info | "Scheduled maintenance {today\|tomorrow\|on Fri 20 Nov} at 14:00 UTC (19:30 your time). Games in progress will resume." | yes |
| active, `all` | active | warn | "ReplayChess is getting an upgrade. Back around 14:00 UTC (19:30 your time)." | no |
| active, areas | active | warn | "Online play is paused for maintenance. Back around …" / "Online play, the coach and game imports are paused for maintenance. …" | no |
| resolved | ≤ 10 min after the end | good | "Maintenance is over. Everything is back." | yes |

Dismissal is kept per `{id}:{kind}` for the app session, so the active banner still shows after the scheduled one was dismissed. Print one time only when the local clock equals UTC.

**Full screen** when `active` and `affects` has `all` (web does this in middleware, which the app never meets). Skip it for admins, during a live game, and let the user into offline features:

- Chip "Scheduled maintenance"; serif title "ReplayChess Is Getting an Upgrade"; lead "{message}. Back around {time}. Nothing you’ve played or saved is affected."
- Countdown mono `mm:ss` (`h:mm:ss` from an hour) + "until we’re back"; progress bar = elapsed share of the window; the timer is hidden from the screen reader and announced politely every 5 min.
- Past `endsAt` and still active: "Taking longer than planned. Check the status page." (without `statusUrl`: "Taking longer than planned. We’ll be back shortly."); poll every 15 s only then and only in the foreground.
- "Still works on this device": Mistake Bank, Legend Lessons ("{n} lessons downloaded"), Play vs bot ("Not rated while we’re away"), each only when it really has local data. [Play vs bot offline] [Status page].
- Over: "We’re Back" / "Maintenance is over. Reload to pick up where you left off." [Reload]; on native go back to the previous screen automatically when the app was in the background.

**Per area**: `online` disables queue, challenge and tournament join, socket acks with `maintenance` show "Online play is paused for maintenance. Back around 14:00 UTC."; `coach` disables the coach composer; `import` disables "Sync now", link and Lichess connect.

**App version gate.** Only the socket has one: the handshake refuses an old protocol with `connect_error "upgrade_required"` (`apps/web-socket/src/server/handshake.ts:84`); treat it as "Update ReplayChess to keep playing online" with a store button. HTTP has no minimum-version signal in the released web. (critic) It is being added as R10 says: send `x-rc-client`; below the minimum every route except the exempt ones answers 426 `client_upgrade_required`, `details {minVersion, storeUrl}` → full-screen "Update"; `GET /api/system/notice` carries `clients.{ios,android}.{min, latest, storeUrl}` → a dismissible "new version" row when `latest` is newer.

---

## 13. Consent (`W/components/consent/*`, `W/lib/consent/*`, `C/consent.ts`, `DR/V3iPhoneCookie`)

Web rule to keep: analytics (PostHog) and error replay (Sentry session replay) are **off until the person allows them**; crash and error reports without name or email are always on.

**API.** `PUT /api/consent {v:1, analytics, replay, marketing, method: accept_all|reject|save, source: banner|settings, anonId?}` → `{consent: ConsentV1|null}` (10 / 60 s by IP; signed out it stores a proof row only when a category is on). `GET /api/consent` → the account's stored choice, or null when signed out. The response's `Set-Cookie: rc_consent` is meaningless to the app: ignore it, keep the choice in local storage with its time and a random 16-character `anonId` (`[A-Za-z0-9_-]`). Both routes sit behind the build switch `consentBar` (404 when off).

**Native UI.** A cookie bar is wrong in an app. Use:

1. A one-time card, first shown on Home (never over onboarding, sign-in or a game). Text "Help us fix the right things? Analytics (PostHog) and error replay stay off unless you allow them." Two equal buttons "Reject non-essential" and "Accept all", link "Preferences". The two buttons must keep the same weight.
2. Settings > Legal/Privacy > "Analytics and error replay": the preferences sheet. "Everything except essential is off until you switch it on. You can change this any time in Settings." Rows: Essential (on, disabled) "Sign-in, your board settings, keeping games in sync. Always on."; Analytics "PostHog: which screens are used, so we fix the right things."; Error replay "A recording of the screen when something breaks, without what you type." Marketing: leave out (send `false`); there is no ad measurement. Buttons "Reject non-essential", "Save choices", "Accept all", link "Cookie policy".
3. Toast 4 s: "All cookies allowed" / "Only essential cookies" / "Your choices are saved" → native "Analytics allowed" / "Only essential" / "Your choices are saved".

**Rules.** Withdrawing stops capture at once and clears the PostHog id. After sign-in (`W/lib/consent/account-sync.ts`): a choice this visitor made signed out and newer than the account's goes up (`source:"banner"`); otherwise the account's stored choice replaces the device's; an account without a stored choice gets nothing written. Sign-out keeps the device choice.

**iOS**: no advertising identifier and no cross-app tracking, so no App Tracking Transparency prompt; the privacy label must still list analytics and diagnostics. Keep it that way: adding any ad or attribution SDK changes this.

---

## 14. Backend changes native needs

Schema changes are migration files only (`prisma/migrations`, applied with `prisma migrate deploy`), never `db push`. All new routes go through `route()` and the registry, so Bearer auth, envelopes and limits come for free.

| # | Priority | Change |
|---|---|---|
| **B1** | must | **Lichess exchange.** New endpoint `accounts.lichess.exchange` in `C/registry/accounts.ts` + body in `C/accounts.ts`: `POST /api/accounts/lichess/exchange`, auth `user`, limit `ACCOUNT_LINK_LIMIT`, Idempotency-Key required, body `{code: 1..512, codeVerifier: /^[A-Za-z0-9\-._~]{43,128}$/, redirectUri: z.enum(NATIVE_LICHESS_REDIRECTS), context: "onboarding"\|"settings"}`, response `LinkData`, errors `conflict`, `upstream_unavailable`, `maintenance`. Handler `W/app/api/accounts/lichess/exchange/route.ts`. Extract the code-exchange, `readAccount`, `linkLichess`, revoke-in-`finally` part of `W/lib/accounts/lichess-oauth.ts:105-200` into `linkLichessWithCode()` used by both routes. The redirect list is a constant: `https://www.playchess.tech/native/lichess` (critic: `www` first; the apex entry is harmless), the dev host's equivalent, `tech.playchess.app:/lichess` |
| **B1b** | must | A plain page `W/app/native/lichess/page.tsx` for when the universal link does not open the app ("Return to the ReplayChess app" + button to the custom scheme). It must not log or forward the query string, and must be `noindex` with `Referrer-Policy: no-referrer`. Add the path to the public route class in `W/lib/auth/route-classes` |
| **B2** | must for push | (critic) **Superseded by `10` §9.5 and `ARCHITECTURE.md` R9:** own route `/api/me/push-devices`, APNs direct for iOS, FCM for Android only. Rejected alternative: **Native push.** (1) `C/notifications.plain.ts`: add `ios`, `android_app` to the platforms. (2) `C/notifications.ts` `PushSubscriptionBody` → union with `{transport:"fcm", token: 1..1024, platform: "ios"\|"android_app", appVersion, locale?, oldToken?}`. (3) Migration on `push_subscriptions` (`packages/db/prisma/schema.prisma:2484`): `transport VARCHAR(8) NOT NULL DEFAULT 'webpush'`, `p256dh` and `auth` nullable; store `fcm:{token}` in the unique `endpoint` column. (4) `W/lib/notify/subscriptions.server.ts` upsert, list and `endpointHash`; `W/app/api/me/push-subscriptions/route.ts` skip the push-host allow-list for `fcm`. (5) Worker: an FCM HTTP v1 sender next to `apps/analysis-worker/src/notify/webpush.ts`, chosen by `transport` in `notify/dispatcher.ts` (`devicesStatement` must select it); treat `UNREGISTERED` / 404 as gone and delete the row. (6) New worker env key for the Firebase service account; APNs key uploaded to Firebase. FCM carries both platforms, so one sender is enough |
| **B3** | must | **Confirm step.** `GET /api/accounts/{provider}/preview?username=` → `AccountPreview {provider, account: LookupData, recent: RecentGame[]\|null, linked}`; registry `C/registry/accounts.ts`, handler calls `getAccountPreview` (`W/lib/data/accounts.ts:102`), auth `user`, the lookup limit |
| **B4** | must | **Own profile body.** `GET /api/me/profile/overview` → `PlayerPublic`, auth `user`, `private, no-cache` + ETag; registry entry in `C/registry/account.ts`, new `W/app/api/me/profile/overview/route.ts` returning `(await loadOwnProfile(rawDb(prisma), viewer.id, ctx.now))?.body`; 404 `not_found` with `details.reason:"no_username"` when null |
| **B5** | must (store) | **Blocked list.** `GET /api/me/blocks?cursor&limit` → `{items:[{username, displayName, avatarUrl, initials, blockedAt}], nextCursor}`; registry `C/registry/account.ts` next to line 420, `GET` in `W/app/api/me/blocks/route.ts`, query on `user_blocks` by `blockerId` |
| **B6** | must (store) | **Anyone can report a person.** `C/registry/reports.ts:14` is `auth:"member"`. Set `auth:"user"`; in `W/lib/reports/reports.server.ts` `createReport` add a member check (402 `subscription_required`, the code the `member` auth level answers) for `mistake` and `puzzle` targets only; `createPlayerReport` needs no other change (it already refuses self-reports and hidden targets, and needs flag `account-v3`) |
| **B7** | must | **Contact from the app.** In `W/app/api/contact/route.ts:43-47` run `botCheck()` only when `ctx.viewer` is null. The hourly limits stay. Signed-out app users get the mail composer. Update `route.test.ts` |
| **B8** | must (billing) | A server endpoint that verifies App Store / Play transactions and writes the same entitlement as Polar, plus store server notifications. Owned by the billing analysis; Plan, Activating and Membership depend on it |
| **B9** | must (billing) | (critic) The field is named `managedBy: "web"\|"app_store"\|"google_play"\|null` (`02` §9.3 item 6), in `MembershipView`, `DeletionPreview.membership` and, for stores only, `GET /api/me` `entitlement`. Was: `MembershipView.origin: "web"\|"app_store"\|"play_store"\|null` in `C/billing.ts:183` and its builder; `actions.*` false for store origins except `startTrial`/`renew`; the same field in `DeletionPreview.membership` (`C/account.ts:83`) so the delete sheet can tell the truth; the deletion plan must not queue `billing_cancel` for a store subscription |
| **B10** | should | `ConsentSource` (`C/consent.ts:9`) add `"app"`, so proof rows show where the choice was made |
| **B11** | must | **Association files.** Serve `/.well-known/apple-app-site-association` (JSON, no redirect) and `/.well-known/assetlinks.json`. The middleware's `SCANNER` regex answers 404 for every `/.well-known/*` except `security.txt` and `apple-app-site-association` (`W/lib/auth/route-classes/index.ts:41`): **add `assetlinks\.json`** and a case in the route-class tests. No association file exists in `W/public` today |
| **B12** | could | `sound.haptics: boolean` (default true) in the preferences schema, so the choice syncs. Until then keep it local |
| **B13** | should (store) | Run the blocked-word check on display names and bios (`W/lib/services/profile.ts` update path, `W/lib/profile/blocked-words.ts` checks usernames only), and give admins a way to clear a bio, name or avatar from a report |
| **B14** | should | `GET /api/help` (public, CDN) returning `HELP_TOPICS`, `HELP_ANSWERS`, `HELP_POPULAR`; correct the `delete-account`, `change-email` and billing answers and allow a per-platform variant |
| **B15** | must | (critic) Settled as `clients` in `GET /api/system/notice` plus 426 `client_upgrade_required` (`01` §11.1 A1), not the shape that follows. Minimum app version: add `app: {minVersion: {ios, android}, latest: {ios, android}}` to `GET /api/system/notice` or a new public `GET /api/app/config` (which can also carry the Lichess client id and flags for signed-out users) |

Not gaps (checked): trial eligibility in `/api/me` already includes the trial ledger; preferences, onboarding, profile write, avatar upload, export, deletion, search, stats and rating history all accept Bearer and need no change.

---

## 15. Owner decisions

1. **How the membership is sold in the apps**: store billing (needed for a purchase button in most regions), or a sign-in-only app that sells nothing, or external links where the stores permit them. This decides Plan, Activating, Membership, "Manage billing" and prices.
2. **What a non-member can do.** On web nobody passes the Plan step without a membership. App Review usually rejects an app that is only a paywall after sign-up. Recommended: "Not now" on the Plan step into a small free area (bot games, one lesson, public profiles).
3. **Final bundle id / package name and the domain** used in universal links and the Lichess redirect (this file assumes `tech.playchess.app` and `playchess.tech`). The domain expires 2027-02-02 with auto-renew off: if it lapses, sign-in links, Lichess linking and push links break in every installed app.
4. **Sign in with Apple.** Google sign-in is offered, so App Store rule 4.8 asks for an equivalent private option. Needs an Apple Services ID and key in Clerk.
5. **Legal text and moderation**: fill the eight placeholders in Terms and Privacy (section 11.3), include the ban on abusive content and the age limit, and name who answers reports and how fast (App Review commonly asks for action within 24 hours).
6. **Privacy declarations**: approve the App Store privacy label and the Play Data safety form (account data, chess games, photos for avatars, diagnostics, optional analytics).
7. **Accounts**: Apple Developer Program, Google Play Console, a Firebase project, an APNs key. Only the owner can enrol, pay and verify identity.
8. **Account deletion web address** for the Play listing (recommended `https://playchess.tech/help#delete-account`, once B14 corrects its text) and the refund wording for store purchases.
9. **Motion**: `appearance.motion = full` overrides the OS setting on web. Recommended on native: the OS Reduce Motion setting always wins.
10. **Support address** hello@playchess.tech as the public store contact.

---

## 16. Risks

- **Lichess linking cannot work before B1 and B11** are on the environment the app talks to. Universal links also fail silently on some Android browsers: keep B1b and the custom scheme.
- **Two writers of preferences.** The app and the web merge per leaf key with a version. An offline edit that is replayed later can overwrite a newer web choice: send only the keys the user changed, never the whole object.
- **Public bodies are cached** up to about 6 minutes. A person who has just gone private or blocked someone still looks public to signed-out callers; the app must honour `/me` first.
- **Flags.** With `account-v3` or `import-v3` off all of these routes answer 404. Do not submit a build for review while they are off in production.
- **Step-up tokens.** If the app retries with the cached session token after verification, deletion loops on 403.
- **Store subscriptions survive account deletion.** Without B9 the sheet says the opposite.
- **Clerk deletion and Apple.** With Sign in with Apple, Apple requires the app's token to be revoked on account deletion. Check that Clerk's `deleteUser` does it; if not, add a purge step beside `clerk_delete`.
- **Copy.** Web strings that say browser, cookie, footer or page must use the native text in this file.
- **Push cost of a mistake.** The worker's dedupe and quiet hours are per user, not per device: a user with web push and the app gets the same notification twice. Decide in B2 whether an app registration on a phone retires the `ios_pwa` / `android` web registration of that phone.

---

## 17. Acceptance checklist

1. Fresh sign-up → all onboarding steps, killed and reopened at each step: resumes at the same step.
2. Link Chess.com (found, not found, closed, linked elsewhere, provider down); link Lichess (allow, deny, close the sheet, kill the app during approval, wrong account).
3. Import runs with the socket off: progress still moves (polling), the finish toast appears once.
4. Change every preference in section 2.2 on the phone, see it on web within 2 s, and the reverse; repeat offline, then reconnect.
5. Own profile: new user, no linked account, private, > 1,000 games, provisional rating. Other profile: public, private, blocked by me, blocking me (identical to private), renamed handle, deleted, signed out.
6. Avatar: HEIC, 20 MB photo, no network halfway, expired upload URL.
7. Block, undo, Blocked players list, report twice within a day, 21st report.
8. Notifications: allow, deny, allow in system Settings, turn off and relaunch (stays off), test, tap on each kind opens the right screen from a killed app.
9. Email and password change with step-up; delete an account with a live game, a web membership, a store membership; wrong case in the confirmation.
10. Export: request, ready event, download, share, cooldown.
11. Maintenance: scheduled, active for one area, active for all, overrun, resolved; during a live game nothing covers the board.
12. Consent: nothing reaches PostHog before consent; withdraw stops it at once; sign-in sync rules.
13. Largest text size, VoiceOver and TalkBack on every screen here, Reduce Motion, dark theme, 320 pt width, tablet landscape split view.
