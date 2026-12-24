# 06. Visual reference of every phone screen

PNGs for every consumer screen, with the route, the states and one line on what each shows. Exact values (colours, type, spacing, copy, endpoints) are in the other specs of this folder; this file says what to look at.

Captured 2026-12-24 from `https://replay-chess-dev-replaychess007-1069.vercel.app` (`dev` build) and from the design boards.

## 1. Where the PNGs are

`REF` = `~/.config/replay-chess/build/native/ref` (outside the repo, about 1 GB, not committed).

| Folder | What | Size of one PNG |
|---|---|---|
| `REF/boards/iphone` | iPhone design boards, every state. Light only. | 393 × 852 pt at 2x, with 54 pt top and 34 pt bottom safe area |
| `REF/boards/android` | Android design boards, every state. Light only. | 412 × 915 dp at 2x |
| `REF/boards/desktop` | Desktop boards. Listed for every screen; they matter where no phone board exists. | mostly 1440 × 900 at 2x |
| `REF/gallery/light`, `REF/gallery/dark` | The shipped components with fixed demo data, every state (`/dev/ui/**`) | 390 × 844 at 2x |
| `REF/app-light`, `REF/app-dark` | The live dev site | 390 × 844 at 2x |

**Names**

- `<screen>__<state>.png`; a second value follows after another `__` (`iphone/V3iPhonePlayHub__default__bot.png`).
- `<name>__full.png` exists when the screen scrolls: the same screen at full content height. Check for it first on any scrolling screen.
- App shots start with `out-` (signed out), `in-` (member) or `nonmember-` (signed in, no membership).
- In §3, `{a,b}` lists the states. Board paths are relative to `REF/boards/`. Gallery and app names exist in both the light and the dark folder; `learn-lesson__*` is light only.
- Each folder has a manifest with the source URL of every shot: `REF/boards/manifest-phone.json`, `REF/boards/manifest-desktop.json`, `REF/{app,gallery/}…/manifest.json`.

## 2. Which picture to trust

1. **Behaviour, copy, prices and states: the gallery and app shots.** They are the shipped code.
2. **Phone layout and platform feel: the iPhone and Android boards.** They show safe areas, platform back buttons and the native-like bars.
3. **Dark theme: gallery and app only.** No board has a dark version.

Where the boards and the shipped app differ (seen side by side in the PNGs):

| Subject | Boards | Shipped app: use this |
|---|---|---|
| Price | $4.99 a month, "−16%", "save 16%" | $5 a month, $50 a year, "−17%", lifetime $200 |
| Payment company | "Card on file with Dodo Payments" | "Card on file with our payment provider" |
| Coach questions | "Unlimited" | "Any move, fair use", with fair-use limit states (`coach__ratelimit_quota-*`) |
| Sign in | Google and Apple, "Keep me signed in" | Google only, no checkbox. Apple's button is only on the boards; the store rules for it are in `02-auth-account-billing.md` |
| Game over button | "See what the coach thinks" | "See What the Coach Thinks" / "See Your Review" / "Open Review" with `review-v3` on (critic: "Analyse Game" is only the flag-off button; `03` §13.6, `10` §7) |
| Button case | "Offer draw", "Start review · 3 moments" | Title Case: "Offer Draw", "Start Review · 3 Moments". Settings and membership mostly keep sentence case in both |
| Moves during a phone game | Two-column list under the board | One-line strip with a list button that opens the Moves sheet (`game__your_move_moves-sheet`) |
| Phone game bottom bar | Back, Offer draw, More | Back, Next, Offer Draw, More |
| Legend practice bottom bar | Offer draw, Restart, … | Restart, Assists, More; Assists adds Hint and Undo (`learn-game__your_move_assists`) |
| Top bar | Title only | `‹ Parent`, title, account button |
| Train sections | List on the hub only | Also a text sub-nav under the top bar: Today, Mistake Bank, Puzzles, Weakness Profile |

iPhone and Android boards differ from each other mainly in the back button (chevron on iPhone, arrow on Android), the size and the safe areas.

**Tab bar.** (critic) The apps have **five** tabs, without Profile, which opens from the avatar (`ARCHITECTURE.md` R7); the PNGs show the web's six. With the dev flags on it has 6 items in this order: Home, Play, Train, Learn, Review, Profile (`apps/web/lib/nav/destinations.ts:122-269`, `showInTabBar`). Home, Train and Review depend on the flags `home`, `train` and `review-v3` (lines 132, 170, 256), so some gallery demos show only Play, Learn, Profile: that is demo data, not a design. It is hidden on a game, a review and all its sub-screens, the Mistake Bank session and Puzzles (`destinations.ts:411-414`). Detail pages show Back instead of the logo (`destinations.ts:368-399`).

**Header on Learn pages.** `/legends`, `/openings` and `/learn/*` use the website header even for members (`in-legends`, `in-openings`). In the native apps give Learn the same top bar and tab bar as every other tab, with the sub-tabs `09-learn.md` §5.0 gives.

## 3. Screens

### 3.1 Shell, tab bar, system states


#### Tab bar, top bar, account sheet

Route: every `(app)` page. Top bar: logo and wordmark on landing pages, `‹ Parent` on detail pages, account initials at the right. Tab bar: 6 items in the app. The account sheet holds Membership, Connected Accounts, Account, Switch to Dark Theme, Install App (web only), Help, Privacy, Terms, Cookie Settings, Sign Out; a subscriber also gets Manage Billing.

- Desktop board: `desktop/V3PaymentFailed__{banner,dismissed,expired,last_day}.png`
- Gallery: `shell__{empty,list,member_page,norating_page,payment_account-menu,payment_last_day_page,payment_page,trial_account-menu,trial_page}.png`
- App: `in-account-menu` (account sheet over Home)

#### Toasts

Route: overlay. iPhone: one toast over a game, above the bottom bar ("Opponent disconnected. They have 30 seconds to reconnect"). Desktop: the toast styles together.

- iPhone board: `iphone/V3iPhoneToasts.png`
- Desktop board: `desktop/V3Toasts.png`

#### Skeletons and empty states

Route: any. Loading skeletons for a list, a game, a review and a profile; the shared empty-state layout.

- Desktop board: `desktop/V3Skeletons__{game,list,profile,review}.png` · `desktop/V3EmptyStates.png`
- Gallery: `skeletons__{game,list,profile,review}.png`

#### Kit specimens

Route: `/dev/ui/sections/*`, `/dev/ui/stage`, `/dev/ui/data`. Every control, colour, type style, overlay and layout part on one page each; the `__full` PNGs hold the whole page. `stage` is the board layout frame, `data` the rate-limit and offline data states.

- Gallery: `sections-controls.png` · `sections-foundations.png` · `sections-layout.png` · `sections-learn.png` · `sections-overlays.png` · `sections-shell.png` · `stage__{empty,game,hub,list}.png` · `data.png`

#### Offline

Route: `/offline`. "You're Offline", the list of what needs a connection, Reload This Page, then the green "Back online" chip.

- iPhone board: `iphone/V3iPhoneOffline__{back_online,checking,offline}.png`
- Desktop board: `desktop/V3Offline__offline.png`
- Gallery: `p11-offline__{back_online,checking,offline}.png`
- App: `out-offline` (caught while back online)

#### Not found

Route: any unknown URL. Tipped-king picture, "Page Not Found", search box, three links, Go Home. A native app needs it only for a dead deep link.

- iPhone board: `iphone/V3iPhoneError404.png`
- Desktop board: `desktop/V3Error404__signed_out.png`
- Gallery: `p11-error-404__{signed_in,signed_out}.png`
- App: `in-not-found`; `out-not-found`

#### Something went wrong

Route: error boundary. Event ID with Copy, Try Again, Go Home, and the optional report form ("What were you doing?") through sent and failed.

- iPhone board: `iphone/V3iPhoneError500__{default,failed_again,report_form,reported,retrying}.png`
- Desktop board: `desktop/V3Error500__default.png` · `desktop/V3ErrorGlobal__{dark,light,reloading}.png`
- Gallery: `p11-error-500__{default,failed_again,report_form,reported,retrying}.png` · `p11-error-global__{dark,light}.png`

#### Maintenance

Route: `/maintenance`. Full page with a countdown and what still works on the device; the banner form (`view-banner_*`) sits above any page.

- Desktop board: `desktop/V3Maintenance__{in_game,page}.png`
- Gallery: `p11-maintenance__{back,countdown,loading,overrun,view-banner_active,view-banner_resolved,view-banner_scheduled}.png`
- App: `out-maintenance` ("We're Back" state, since nothing is down)

#### Too many requests

Route: `/too-many-requests`, or inline. "Slow Down a Little" with a live countdown on the disabled button; the inline form replaces one card.

- Desktop board: `desktop/V3RateLimited__{inline,inline_ready,page}.png`
- App: `out-too-many-requests`

#### Session expired

Route: overlay on any page. "You've Been Signed Out" sheet with Sign In Again; `in_game_*` is the quiet version during a game.

- Desktop board: `desktop/V3SessionExpired__{in_game_ok,in_game_refresh,modal,signing_in}.png`

#### Command palette and shortcuts

Route: overlay, keyboard only. Web-only (⌘K and `?`). Use it as the reference for search results if the apps get a search screen.

- Desktop board: `desktop/V3CommandPalette__{ask,closed,open}.png` · `desktop/V3Shortcuts__{closed,open}.png`

#### Cookie consent

Route: overlay. Consent bar and preferences (Essential, Analytics, Error replay, Marketing). Native: the same three choices belong in Settings.

- iPhone board: `iphone/V3iPhoneCookie__{bar,gone,preferences,saved}.png`
- Desktop board: `desktop/V3CookieConsent__{bar,gone,preferences,saved}.png`
- Gallery: `p11-consent__{bar,gone,preferences,saved}.png`
- App: `out-landing-cookie-settings` (preferences sheet)

#### Install and update prompts

Route: overlay. Web app only. Do not build.

- iPhone board: `iphone/V3iPhonePwaInstall__{dismissed,gone,steps}.png`
- Android board: `android/V3AndroidPwaInstall__{gone,installed,installing,prompt,snoozed}.png`
- Desktop board: `desktop/V3PwaInstall__prompt.png` · `desktop/V3PwaUpdate__{in_game,later,ready,refreshing}.png`
- Gallery: `p11-pwa-install__{platform-android_installed_auto-0,platform-android_installing_auto-0,platform-android_prompt_auto-0,platform-android_snoozed_auto-0,platform-ios_dismissed_auto-0,platform-ios_gone_auto-0,platform-ios_steps_auto-0}.png` · `p11-pwa-update.png`

### 3.2 Sign in and onboarding


#### Landing

Route: `/` signed out. Headline "Stop Repeating The Same Mistakes", a real position to look at, START 7-DAY FREE TRIAL, See Pricing. Base for the native welcome screen.

- iPhone board: `iphone/V3iPhoneLanding.png`
- Desktop board: `desktop/V3Landing__default.png`
- Gallery: `p11-landing__{default,loading,signed_in}.png`
- App: `out-landing`; `out-landing-menu` (menu open)

#### Sign in

Route: `/sign-in`. Google button, email, password with show/hide, Forgot Password?, and the errors for unknown email, wrong password and rate limit.

- iPhone board: `iphone/V3iPhoneSignIn__{default,loading,oauth_loading,rate_limited,unknown_email,wrong_password}.png`
- Desktop board: `desktop/V3SignIn__default.png`
- Gallery: `p11-sign-in__{default,default_returnNote-0,loading,oauth_loading,rate_limited,unknown_email,wrong_password}.png`
- App: `out-sign-in` (Clerk's own form, not the design: see §4)

#### Sign up

Route: `/sign-up`. "Create Your Account", three benefits, Google, email and password, terms line; empty, weak-password and email-taken errors.

- iPhone board: `iphone/V3iPhoneSignUp__{default,email_taken,empty_fields,loading,weak_password}.png`
- Desktop board: `desktop/V3SignUp__default.png`
- Gallery: `p11-sign-up__{default,email_taken,empty_fields,loading,oauth_loading,weak_password}.png`
- App: `out-sign-up` (Clerk's own form)

#### Verify email

Route: `/sign-up/verify`. Six code boxes, Verify, resend with cooldown; wrong and expired code.

- Desktop board: `desktop/V3VerifyEmail__{default,expired,resend_cooldown,verifying,wrong_code}.png`
- Gallery: `p11-verify__{default,expired,resend_cooldown,verifying,wrong_code}.png`

#### Reset password

Route: `/reset-password`. Email, then code and new password, then "You're all set".

- Desktop board: `desktop/V3ResetPassword__{default,done,saving,sending,sent,unknown_email}.png`
- Gallery: `p11-reset__{default,done,saving,sending,sent,unknown_email}.png`
- App: `out-reset-password` (404 on dev: see §4)

#### Onboarding: welcome

Route: `/onboarding/welcome`. "Welcome, <name>", the four steps with their times, first legend position, Get Started.

- iPhone board: `iphone/V3iPhoneOnbWelcome.png`
- Desktop board: `desktop/V3OnbWelcome.png`
- Gallery: `onboarding-welcome__{already_linked,default,trial_used,trialing}.png`
- App: `nonmember-onboarding-welcome`

#### Onboarding: link accounts (step 1)

Route: `/onboarding/link`. "Bring your games." Chess.com username with Look Up Profile, Connect Lichess, what we import, Continue, Skip for Now.

- iPhone board: `iphone/V3iPhoneOnbLink__{default,found,lichess_denied,not_found,private_profile,rate_limited,validating}.png`
- Desktop board: `desktop/V3OnbLink__default.png`
- Gallery: `onboarding-link__{default,found,found_no_games,invalid,lichess_denied,lichess_error,lichess_pending,linked_elsewhere,not_found,private_profile,rate_limited,upstream,validating}.png`
- App: `nonmember-onboarding-link`

#### Onboarding: is this you? (step 1)

Route: `/onboarding/confirm`. Profile found: ratings by speed, rated-game count, three most recent games, That's Me, Not Me.

- iPhone board: `iphone/V3iPhoneOnbPreview__{default,loading,no_games}.png`
- Desktop board: `desktop/V3OnbPreview__default.png`
- Gallery: `onboarding-confirm__{default,lichess,loading,no_games,private,recent_failed,unavailable}.png`

#### Onboarding: level (step 2)

Route: `/onboarding/level`. "Where are you now?" Six bands from New to Chess to 2000+, prefilled from the linked account, and a sample puzzle.

- iPhone board: `iphone/V3iPhoneOnbRating__{manual,prefilled}.png`
- Desktop board: `desktop/V3OnbRating__prefilled.png`
- Gallery: `onboarding-level__{lichess,manual,new_to_chess,prefilled}.png`
- App: `nonmember-onboarding-level`

#### Onboarding: goals (step 3)

Route: `/onboarding/goals`. Five goal chips, 5/10/20 minutes a day, and the sample day they produce.

- iPhone board: `iphone/V3iPhoneOnbGoals__{default,none_selected}.png`
- Desktop board: `desktop/V3OnbGoals__default.png`
- Gallery: `onboarding-goals__{all_goals_5_min,default,none_selected,only_friends}.png`
- App: `nonmember-onboarding-goals`

#### Onboarding: plan (step 4)

Route: `/onboarding/plan`. "Start your 7-day free trial." Monthly/Yearly switch, price card, what arrives today/tomorrow/week 1, Start 7-Day Free Trial.

- iPhone board: `iphone/V3iPhoneOnbPlan__{default__monthly,default__yearly,loading__monthly,loading__yearly}.png`
- Desktop board: `desktop/V3OnbPlan__default.png`
- Gallery: `onboarding-plan__{abandoned,default,failed,loading,not_configured,start_error,trial_used,yearly}.png`
- App: `nonmember-onboarding-plan`

#### Onboarding: activating

Route: `/onboarding/activating`, `/checkout/activating`. Waiting for the payment to be confirmed: polling, success, stalled (Check Again, Contact Support), failed ("Card wasn't accepted"). `activating` is the same screen in both flows.

- iPhone board: `iphone/V3iPhoneOnbActivating__{polling,stalled,success}.png`
- Desktop board: `desktop/V3OnbActivating__polling.png` · `desktop/V3CheckoutActivating__{failed,polling,stalled,success}.png`
- Gallery: `onboarding-activating__{failed,paid_polling,paid_success,polling,stalled,success}.png` · `activating__{checkout_failed,checkout_polling,checkout_stalled,checkout_success,onboarding_failed,onboarding_polling,onboarding_stalled,onboarding_success}.png`

#### Onboarding: done

Route: `/onboarding/done`. "You're set." Import progress and a legend position to play while waiting; Go to Home, Play First Legend Position.

- iPhone board: `iphone/V3iPhoneOnbDone__{import_failed,imported,importing}.png`
- Desktop board: `desktop/V3OnbDone__importing.png`
- Gallery: `onboarding-done__{import_failed,imported,importing,importing_reading,no_legend,nothing_linked,paid_member,trial_starting,zero_games}.png`

### 3.3 Home


#### Home

Route: `/home`. Greeting, rating and games-this-week chips, the game to continue on a board with Start Review; below it Mistake Bank, This Week, Play (Quick Match, Challenge a Friend, Play a Bot) and Recent Games (see `home__populated__full.png`). `new_user` offers the Opera Game instead. No phone board exists: the gallery and app PNGs are the phone design.

- Desktop board: `desktop/V3Home__{import_running,loading,new_user,payment_failed,populated,trial}.png` · `desktop/V3HomeNewUser__new_user.png` · `desktop/V3HomeLoading__loading.png`
- Gallery: `home__{analysing,clean,import_running,loading,new_user,nothing_due,payment_failed,populated,stress-1,trial}.png`
- App: `in-home` (review waiting); `in-home-real-imports` (clean game); `in-home-heavy` (heavy account); `in-new-home` (new user); `in-trial-home` (import running)

### 3.4 Play and live game


#### Play hub

Route: `/play`, `?tab=legend|bot|friend|online`. Opponent line, the Legend/Bot/Friend/Online switch, then that tab's form: position list with search, bot strength slider, rated switch, 9 time controls, colour, starting position, one button. `limit` is the ended-membership state.

- iPhone board: `iphone/V3iPhonePlayHub__{creating__bot,creating__friend,creating__legend,creating__online,default__bot,default__friend,default__legend,default__online,error__bot,error__friend,error__legend,error__online,limit__bot,limit__friend,limit__legend,limit__online,loading__bot,loading__friend,loading__legend,loading__online,search_empty__bot,search_empty__friend,search_empty__legend,search_empty__online}.png`
- Android board: `android/V3AndroidPlayHub__{creating__bot,creating__friend,creating__legend,creating__online,default__bot,default__friend,default__legend,default__online,error__bot,error__friend,error__legend,error__online,limit__bot,limit__friend,limit__legend,limit__online,loading__bot,loading__friend,loading__legend,loading__online,search_empty__bot,search_empty__friend,search_empty__legend,search_empty__online}.png`
- Desktop board: `desktop/V3PlayHub__default.png`
- Gallery: `play-hub__{bot_creating,bot_default,bot_limit,friend_default,friend_default_opponent-martin_k,friend_limit,legend_creating,legend_default,legend_error,legend_limit,legend_limit_reason-trial_available,legend_loading,legend_search_empty,online_default,online_default_live-1,online_default_offline-1,online_limit}.png`
- App: `in-play`; `in-play-legend`; `in-play-bot`; `in-play-friend`; `in-play-online`

#### Finding an opponent

Route: `/play/online`. Board with your side, SEARCHING and elapsed time, range widening note, Cancel Search. `timeout` is "No Opponent Found" with Play Against Bot.

- iPhone board: `iphone/V3iPhoneQueue__{cancelling,creating,error,initializing,offline,searching,timeout,widened}.png`
- Android board: `android/V3AndroidQueue__{cancelling,creating,error,initializing,offline,searching,timeout,widened}.png`
- Desktop board: `desktop/V3Queue__searching.png` · `desktop/V3NoOpponent__timeout.png`
- Gallery: `play-queue__{cancelling,creating,error,error_in_game,error_moved,error_rate_limited,initializing,offline,searching,searching_pos-start,timeout,widened}.png`

#### Match found

Route: `/play/online`. Opponent, your colour, a 3-second ring, Go to the Board.

- iPhone board: `iphone/V3iPhoneMatchFound__{countdown,ready}.png`
- Android board: `android/V3AndroidMatchFound__{countdown,ready}.png`
- Desktop board: `desktop/V3MatchFound__countdown.png`
- Gallery: `play-match__{countdown,countdown_merged-1,countdown_pos-start,ready}.png`

#### Challenge a friend

Route: `/play/friend/[code]`. Link with Copy Link, "Waiting for your friend" clock, Cancel Challenge; copied, expired, cancelled, joined. The QR code is hidden at 600 px and narrower (`apps/web/features/play/challenge/challenge.css:62-63`), so phones show none.

- Desktop board: `desktop/V3ChallengeShare__{cancelled,copied,error,expired,waiting}.png`
- Gallery: `play-challenge__{cancelled,copied,error,expired,joined,waiting,waiting_start-legend}.png`

#### Accept a challenge

Route: `/join/[code]`. "<name> challenges you": time, colour, rated line, Accept Challenge or Decline; signed-out, own-link, already-started, unavailable and paywalled forms.

- Desktop board: `desktop/V3ChallengeAccept__{already_started,default,joining,loading,logged_out,own_link,paywalled,unavailable}.png` · `desktop/V3ChallengeAcceptGuest__logged_out.png`
- Gallery: `play-accept__{already_started,default,default_start-legend,joining,loading,logged_out,own_link,paywalled,paywalled_reason-expired,paywalled_reason-trial_available,unavailable}.png`
- App: `out-join-unknown-code` ("This Game Doesn't Exist")

#### Shared position

Route: `/s/[code]`. Someone's position with its themes: Challenge a Friend, Play vs Bot; the owner also gets Copy Link and Stop Sharing.

- Desktop board: `desktop/V3PositionShare__{creating,default,loading,not_found,paywalled}.png`
- Gallery: `play-share__{creating,default,default_anonymous,default_fen,default_game,default_guest,default_owner,loading,not_found,paywalled}.png`
- App: `out-shared-position-unknown` (not available)

#### Game: study phase and first moves

Route: `/game/[ref]`. Clocks read STUDY with a countdown and I'm Ready; then "Make your first move" with a 30-second ring.

- iPhone board: `iphone/V3iPhoneGame__{abort,loading,rematch_first,rematch_study,rematch_your,study,study_last5,study_reconnect,waiting}.png`
- Android board: `android/V3AndroidGame__{abort,loading,rematch_first,rematch_study,rematch_your,study,study_last5,study_reconnect,waiting}.png`
- Desktop board: `desktop/V3StudyPhase__study.png`
- Gallery: `game__{abort,loading,rematch_first,rematch_study,rematch_your,study,study_last5,study_reconnect,waiting}.png`

#### Game: in play

Route: `/game/[ref]`. Opponent bar, board, your bar with the running clock dark, one-line move strip, bottom bar Back · Next · Offer Draw · More. States: selection, check, illegal, premove, promotion, low time, viewing an old move, draw offers, resign confirm, bot, tournament, spectate.

- iPhone board: `iphone/V3iPhoneGame__{bot,check,draw_declined,draw_received,draw_sent,illegal,low_time,premove,premove_cancelled,promotion,resign_confirm,spectate,their_move,tournament,viewing,your_move}.png` · `iphone/V3iPhoneGameDrawOffer.png`
- Android board: `android/V3AndroidGame__{bot,check,draw_declined,draw_received,draw_sent,illegal,low_time,premove,premove_cancelled,promotion,resign_confirm,spectate,their_move,tournament,viewing,your_move}.png` · `android/V3AndroidGameDrawOffer.png`
- Desktop board: `desktop/V3Game__your_move.png` · `desktop/V3GameTheirMove__their_move.png` · `desktop/V3GameCheck__check.png` · `desktop/V3GameIllegal__illegal.png` · `desktop/V3GamePremove__premove.png` · `desktop/V3GamePromotion__promotion.png` · `desktop/V3GameLowTime__low_time.png` · `desktop/V3GameDrawOffer__draw_received.png` · `desktop/V3GameResign__resign_confirm.png` · `desktop/V3GameBot__bot.png` · `desktop/V3Spectate__spectate.png` · `desktop/V3GamePrototype.png` · `desktop/V4TournamentGame__tournament.png`
- Gallery: `game__{bot,check,draw_declined,draw_received,draw_sent,illegal,low_time,premove,premove_cancelled,promotion,resign_confirm,spectate,stress-1,their_move,tournament,viewing,your_move,your_move_more-menu,your_move_moves-sheet,your_move_offer-draw}.png`

#### Game: connection states

Route: `/game/[ref]`. Opponent disconnected ring and return time, your reconnecting chip, rejected move, "Lost sync with the game server".

- iPhone board: `iphone/V3iPhoneGame__{opp_disconnected,opp_reconnected,reconnected,reconnecting,rejected,server_error}.png`
- Android board: `android/V3AndroidGame__{opp_disconnected,opp_reconnected,reconnected,reconnecting,rejected,server_error}.png`
- Desktop board: `desktop/V3GameOppDisconnected__opp_disconnected.png` · `desktop/V3GameReconnecting__reconnecting.png`
- Gallery: `game__{opp_disconnected,opp_reconnected,reconnected,reconnecting,rejected,server_error}.png`

#### Game over

Route: `/game/[ref]`. Result heading (VICTORY, DEFEAT, DRAW, RESULT), reason and move number, Analyse Game, Rematch, New Game, share; rematch offers; accuracy line once analysed.

- iPhone board: `iphone/V3iPhoneGame__{already_ended,over_abandoned,over_aborted,over_agreement,over_analysing,over_checkmate_loss,over_checkmate_win,over_fifty,over_guest,over_insufficient,over_legend,over_rematch_declined,over_rematch_expired,over_rematch_received,over_rematch_sent,over_resign_loss,over_resign_win,over_spectator,over_stalemate,over_threefold,over_timeout_insufficient,over_timeout_loss,over_timeout_win,over_tournament}.png` · `iphone/V3iPhoneGameOver.png`
- Android board: `android/V3AndroidGame__{already_ended,over_abandoned,over_aborted,over_agreement,over_analysing,over_checkmate_loss,over_checkmate_win,over_fifty,over_guest,over_insufficient,over_legend,over_rematch_declined,over_rematch_expired,over_rematch_received,over_rematch_sent,over_resign_loss,over_resign_win,over_spectator,over_stalemate,over_threefold,over_timeout_insufficient,over_timeout_loss,over_timeout_win,over_tournament}.png` · `android/V3AndroidGameOver.png`
- Desktop board: `desktop/V3GameOver__over_checkmate_win.png` · `desktop/V3GameOverLoss__over_resign_loss.png` · `desktop/V3GameOverDraw__over_agreement.png` · `desktop/V3GameOverTimeout__over_timeout_loss.png` · `desktop/V3GameOverLegend__over_legend.png` · `desktop/V3RematchOffer__over_rematch_received.png` · `desktop/V4TournamentGameOver__over_tournament.png`
- Gallery: `game__{already_ended,over_abandoned,over_aborted,over_agreement,over_analysing,over_checkmate_loss,over_checkmate_win,over_fifty,over_guest,over_insufficient,over_legend,over_rematch_declined,over_rematch_expired,over_rematch_received,over_rematch_sent,over_resign_loss,over_resign_win,over_spectator,over_stalemate,over_threefold,over_timeout_insufficient,over_timeout_loss,over_timeout_win,over_tournament}.png` · `game-over__{analysing,clean,done,failed,legend,legend_followed,legend_opponent,legend_pending,queued,skipped,terminal}.png`
- App: `in-game-finished` (opened after it ended); `in-game-finished-legend` (legend game)

#### Board states

Route: `/dev/ui/board`. The board alone: last move, check, premove, promotion picker, study lock, engine arrows, move-quality badges, castling, en passant. Exact reference for the native board.

- Gallery: `board__{arrows,badges,castle,check,enpassant,premove,promotion,start,study}.png`

### 3.5 Review, coach, practice


#### My games

Route: `/games`, `?source=replay|chesscom`. Search, Filter, source tabs with counts (only when a second source exists), rows of result tag, opponent and rating, one-line finding, date.

- Desktop board: `desktop/V3GamesArchive__{default,empty,error,filters_open,import_running,loading}.png` · `desktop/V3GamesArchiveFilters__filters_open.png` · `desktop/V3GamesArchiveEmpty__empty.png`
- Gallery: `games__{default,default_next-error,empty,error,filters_open,import_running,loading,stress-1}.png`
- App: `in-games`; `in-games-filter` (filter sheet); `in-games-heavy` (677 games, tabs); `in-games-chesscom`; `in-games-replay-tab`; `in-new-games` (empty)

#### Review: summary

Route: `/review/[ref]`. Evaluation bar by the opponent, board, badged move strip, accuracy line, the coach's paragraph, win-chance graph, Start Review · N Moments.

- iPhone board: `iphone/V3iPhoneReview__{clean,summary}.png`
- Android board: `android/V3AndroidReview__{clean,summary}.png`
- Desktop board: `desktop/V3ReviewSummary__summary.png` · `desktop/V3ReviewClean__clean.png` · `desktop/V3KeyMoments__{clean,summary}.png`
- Gallery: `review__{clean,clean_loss,done,live-1,moves,no_moments,summary,summary_stress-1}.png`
- App: `in-review-summary` (3 moments); `in-review-clean` (clean game); `in-review-menu` (… menu)

#### Review: key moment

Route: `/review/[ref]?m=N`. "MOMENT 1 OF 3", what would you play, plan chips (Attack, Defend, Trade, Improve a Piece, Not Sure), Reveal the Answer; then the found, tried or revealed answer with arrows and the line.

- iPhone board: `iphone/V3iPhoneReview__moment.png`
- Android board: `android/V3AndroidReview__moment.png`
- Desktop board: `desktop/V3KeyMoments__moment.png`
- Gallery: `review__{moment,moment_ask,moment_found,moment_found_retry,moment_line,moment_m-1,moment_m-2,moment_m-3,moment_pickLine,moment_reveal,moment_reveal_stress-1_side-b,moment_tried}.png`
- App: `in-review-moment1`

#### Review: analysing, failed, not graded

Route: `/review/[ref]`. Progress by move and percent while moves stay browsable; retry; "This game is too short to review."

- iPhone board: `iphone/V3iPhoneReview__{analysing,failed}.png`
- Android board: `android/V3AndroidReview__{analysing,failed}.png`
- Desktop board: `desktop/V3ReviewAnalysing__analysing.png` · `desktop/V3ReviewFailed__failed.png` · `desktop/V3KeyMoments__{analysing,failed}.png`
- Gallery: `review__{analysing,failed,none,queued,running,skipped,terminal,writing}.png`
- App: `in-review-not-analysed` (too short)

#### Review complete

Route: `/review/[ref]/complete`. Accuracy, moments and found counts, Drill These N Mistakes, links, then the list of moments.

- Desktop board: `desktop/V3RvComplete__{default,nothing}.png` · `desktop/V3RvCompleteClean__nothing.png` · `desktop/V3ReviewComplete__{default,nothing_added}.png`
- Gallery: `review-complete__{default,noMoments,nothing,partial}.png`
- App: `in-review-complete`

#### Share a review

Route: `/review/[ref]/share`. Preview card, Create Link then Copy Link, Download Image (1200 × 630 PNG), Post to X, Copy PGN with Comments, Show My Username.

- Desktop board: `desktop/V3RvShare__{generating,ready}.png`
- Gallery: `review-share__{copied,error,generating,idle,rate_limited,ready,revoked}.png`
- App: `in-review-share`; `out-shared-review-expired` (the public `/r/[code]` page after its 30 days)

#### You vs the legend

Route: `/review/[ref]/legend`. Compares a legend-position game with the real one: matched-move count, where the paths split, tabs Explanation, Your Moves, <Legend>'s Moves, Practice; audio player when narrated.

- Desktop board: `desktop/V3LegendCompare__{audio_failed,default,default__legend_moves,default__practice,default__your_moves,loading,no_explanation}.png` · `desktop/V3TryCompare__{default,error,loading}.png`
- Gallery: `compare__{audio_failed,default,default_explanation,default_legend_moves,default_practice,default_stress-1,default_your_moves,error,followed,loading,no_explanation,opponent_left,pending_evals}.png`
- App: `in-review-legend-game`

#### Ask the coach

Route: `/review/[ref]/coach`, `/coach`. Small board over a sheet: position line, opening message, suggested questions, chat with VERIFIED tag, Show on Board, Listen; error with the engine's line, fair-use limits, paywall.

- iPhone board: `iphone/V3iPhoneCoach__{error,explain,paywall,ratelimit,streaming,suggested,typing}.png`
- Android board: `android/V3AndroidCoach__{error,explain,paywall,ratelimit,streaming,suggested,typing}.png`
- Desktop board: `desktop/V3CoachSuggested__suggested.png` · `desktop/V3CoachExplain__explain.png` · `desktop/V3CoachTyping__typing.png` · `desktop/V3CoachStreaming__streaming.png` · `desktop/V3CoachError__{error,explain,paywall,ratelimit,streaming,suggested,typing}.png` · `desktop/V3CoachRateLimit__ratelimit.png` · `desktop/V3CoachPaywall__paywall.png`
- Gallery: `coach__{error,error_fallback-engine_unavailable,error_fallback-paused,error_fallback-refusal,error_fallback-unverified,error_fallback-upstream,explain,in_flight,not_ready,offline,paywall,paywall_reason-expired,paywall_reason-payment_failed,paywall_reason-trial_used,ratelimit,ratelimit_quota-cost,ratelimit_quota-day,ratelimit_quota-month,ratelimit_quota-trial,ratelimit_quota-trial_day,stopped,streaming,streaming_stress-1_history-3,suggested,suggested_history-3,suggested_scope-general,typing}.png`
- App: `in-review-coach` (about one review); `in-coach-legend-game` (about a legend game); `in-coach` (general); `in-coach-expanded` (sheet expanded)

#### Practice against the engine

Route: `/practice?game=&ply=` or `?fen=`. Untimed game from a position: Take Back, Reset, Hint, engine-ready line.

- Desktop board: `desktop/V3Practice__{default,engine_failed,engine_loading,offline}.png`
- Gallery: `practice__{default,default_source-fen,default_source-game,default_source-position,default_stress-1,engine_failed,engine_loading,offline,over}.png`
- App: `in-practice-game` (from a review); `in-practice-fen` (from a FEN); `in-practice-illegal` (bad position)

#### How we grade

Route: `/how-we-grade`. Every move label with its badge, the accuracy formula and the Weakness Profile method.

- Desktop board: `desktop/V3HowWeGrade.png`
- App: `out-how-we-grade`

### 3.6 Train


#### Train hub

Route: `/train`. Streak and minutes, Today's Plan steps with DUE NOW / STEP N / DONE tags, All Training list, Start Today's Plan · ~N min.

- iPhone board: `iphone/V3iPhoneTrainHub__{default,loading,nothingdue}.png`
- Android board: `android/V3AndroidTrainHub__{default,loading,nothingdue}.png`
- Desktop board: `desktop/V3TrainHub__default.png` · `desktop/V3TrainHubDone__nothingdue.png` · `desktop/V3TrainHubLoading__loading.png`
- Gallery: `train-hub__{cap_reached,default,default_stress-1,loading,loading_route-1,new_user,nothingdue,partial}.png`
- App: `in-train` (no streak); `in-train-heavy` (all four sections); `in-trial-train` (trial); `in-new-train` (nothing linked)

#### Mistake Bank

Route: `/train/bank`. Due and next-batch chips, Due/All tabs, Filter, rows with mini board, theme, badge and move played, five-dot progress, DUE tag, … menu, Review N Due.

- iPhone board: `iphone/V3iPhoneMistakeBank__{default,filtered,loading}.png` · `iphone/V3iPhoneBank__{caughtup,due,empty,loading}.png`
- Android board: `android/V3AndroidMistakeBank__{default,filtered,loading}.png` · `android/V3AndroidBank__{caughtup,due,empty,loading}.png`
- Desktop board: `desktop/V3MistakeBank__default.png` · `desktop/V3BankEmpty__{caughtup,empty,loading}.png` · `desktop/V3BankCaughtUp__caughtup.png` · `desktop/V3BankLoading__loading.png`
- Gallery: `train-bank__{cap_reached,caughtup,default,default_stress-1,due,empty,filtered,filtered_open-1,loading,remove}.png`
- App: `in-bank`; `in-bank-filter` (filter sheet); `in-bank-row-menu` (Remove From Bank); `in-bank-heavy` (445 positions); `in-new-bank` (empty)

#### Mistake Bank session

Route: `/train/bank/session`. Solve your own mistake: prompt, board, hint, wrong, correct with grade buttons (Again, Hard, Good, Easy), solution, themes.

- Desktop board: `desktop/V3BankSession__solve.png`
- Gallery: `train-runner__{broken,cap_reached,caughtup,correct,done,hint,hint_arrow,nothing_matches,resumed,review_position,saving,solution,solve,solve_stress-1,themes,wrong}.png`

#### Puzzles

Route: `/train/puzzles`. Same runner over Lichess puzzles: rating and streak line, Hint, grade buttons, solution, themes sheet.

- iPhone board: `iphone/V3iPhonePuzzle__{correct,hint,solution,solve,themes,wrong}.png`
- Android board: `android/V3AndroidPuzzle__{correct,hint,solution,solve,themes,wrong}.png`
- Desktop board: `desktop/V3PuzzleSolve__solve.png` · `desktop/V3PuzzleHint__{correct,hint,solution,solve,themes,wrong}.png` · `desktop/V3PuzzleWrong__wrong.png` · `desktop/V3PuzzleCorrect__correct.png` · `desktop/V3PuzzleSolution__solution.png` · `desktop/V3PuzzleThemes__themes.png`
- Gallery: `train-puzzles__{broken,correct,done,hint,hint_arrow,resumed,saving,solution,solve,solve_stress-1,themes,wrong}.png`

#### Session summary

Route: `/train/session/[ref]/summary`. "Done for today." Solved, first-try and with-hint counts, milestone tag, Continue With Puzzles, Back to Train, then how you graded them (Again, Hard, Good, Easy) with the next review of each.

- Desktop board: `desktop/V3SessionSummary__default.png` · `desktop/V3SessionPerfect__{default,perfect}.png`
- Gallery: `train-summary__{default,default_stress-1,perfect,puzzles,saving}.png`

#### Weakness Profile

Route: `/train/weakness`. One-sentence finding, top three patterns with points lost and Drill, then tabs By Phase, Clock, Openings, Strengths against your rating band. Below 20 games: PRELIMINARY with a progress bar. `computing` shows percent, time left and four steps.

- iPhone board: `iphone/V3iPhoneWeaknessProfile__{default,loading}.png`
- Android board: `android/V3AndroidWeaknessProfile__{default,loading}.png`
- Desktop board: `desktop/V3WeaknessProfile__default.png` · `desktop/V3WeaknessInsufficient__insufficient.png` · `desktop/V3WeaknessComputing__computing.png`
- Gallery: `weakness__{bullet_offer,computing,computing_almost,computing_orphaned,computing_stalled,failed,failed_again,failed_rate_limited,few_patterns,insufficient,insufficient_few,insufficient_zero,loading,no_band,no_clock,none_eligible,paused,ready,ready_flash,ready_lesson-1,ready_stress-1,ready_updating,see_all,tab_clock,tab_openings,tab_strengths}.png`
- App: `in-weakness-ready` (ready); `in-weakness-spread` (no single weakness); `in-weakness-insufficient` (7 of 20 games); `in-new-weakness` (0 games)

#### Weakness drill setup

Route: `/train/weakness/[pattern]`. Sheet: 10 or 20 positions, Fill With Matched Lichess Puzzles, the mix, Start Drill.

- Desktop board: `desktop/V3WeaknessDrill__{computing,drill,insufficient}.png`
- Gallery: `weakness__{drill,drill_empty,drill_lesson-1,drill_mix_off,drill_rate_limited,drill_size20,drill_starting,drill_time_pressure,drill_unmatched,drill_zero_own}.png`
- App: `in-weakness-drill`

### 3.7 Learn


#### Legends

Route: `/legends`. Search, era filter, list of legends with dates and position count.

- Desktop board: `desktop/V3LegendsCatalogue__default.png` · `desktop/V3LegendsEmpty__{default,empty,filtered}.png`
- App: `in-legends`; `out-legends`; `out-legends-filter` (filter open)

#### Legend

Route: `/legends/[slug]`. Name, dates, one paragraph, Play as <Name>, Famous Games, Positions to Play, From the Blog. The V3LegendGame* boards show the famous game's page content.

- Desktop board: `desktop/V3LegendDetail.png` · `desktop/V3LegendGameOpera.png` · `desktop/V3LegendGameAnderssen.png` · `desktop/V3LegendGamePaulsen.png`
- App: `in-legend-detail`; `out-legend-detail`; `out-legend-detail-kasparov`

#### Legend positions

Route: `/legends/positions`. Selected position on a board with its story, Featured Positions list with theme tags, theme filter, Play vs Bot, See Details.

- Desktop board: `desktop/V3TryCatalogue__{default,error,loading,offline}.png`
- Gallery: `learn-catalogue__{default,empty,error,loading,stress-1,upcoming}.png`
- App: `in-legend-positions`; `out-legend-positions`; `out-legend-positions-filter` (filter open)

#### Legend position

Route: `/legends/positions/[slug]`. Board with both clocks, event line, WHITE TO MOVE / 5+3 BLITZ / VS ENGINE tags, About This Game, Play This Position.

- iPhone board: `iphone/V3iPhoneTryPosition__{default,loading,not_found}.png`
- Desktop board: `desktop/V3TryPosition__default.png`
- App: `in-legend-position`; `out-legend-position` (Start 7-Day Free Trial instead)

#### Legend practice game

Route: `/play/legend/[slug]` then `/game/[ref]`. Game against the engine with the legend's side: Restart, Assists (Hint, Undo), More, game-over with rematch and next position. The five boards are the five positions.

- iPhone board: `iphone/V3iPhoneTryGame.png` · `iphone/V3iPhoneTryGameAK.png` · `iphone/V3iPhoneTryGameBF.png` · `iphone/V3iPhoneTryGameKT.png` · `iphone/V3iPhoneTryGameTS.png`
- Android board: `android/V3AndroidTryGame.png` · `android/V3AndroidTryGameAK.png` · `android/V3AndroidTryGameBF.png` · `android/V3AndroidTryGameKT.png` · `android/V3AndroidTryGameTS.png`
- Desktop board: `desktop/V3TryGame__your_move.png` · `desktop/V3TryGameAK.png` · `desktop/V3TryGameBF.png` · `desktop/V3TryGameKT.png` · `desktop/V3TryGameTS.png` · `desktop/V3TryGameOver__over_guest.png`
- Gallery: `learn-game__{check,engine_failed,other_tab,over_checkmate_win,over_resign_loss,promotion,rejected,stress-1,study,their_move,your_move,your_move_assists,your_move_more-menu}.png`
- App: `in-play-legend-position-start-error` (**error state**: my capture blocked the POST that starts the game)

#### Legend lesson

Route: `/learn/lessons/[slug]`. Narrated game that stops for you to find the move: stars so far, CHALLENGE 1 / 3, Hint, Show Me the Move, transport bar with speed.

- iPhone board: `iphone/V3iPhoneLesson__{guess,narrating}.png`
- Android board: `android/V3AndroidLesson__{guess,narrating}.png`
- Desktop board: `desktop/V3LessonPlayer__narrating.png` · `desktop/V3LessonGuess__{guess,narrating}.png`
- Gallery: `learn-lesson__{android_guess,android_hint,android_start,iphone_start}.png`

#### Lesson complete

Route: `/learn/lessons/[slug]/complete`. Final position, 0–3 stars, what you found, milestone tag, Replay for 3 Stars, Play It Out, Back to Legend Lessons.

- Desktop board: `desktop/V3LessonComplete.png`
- Gallery: `learn-lesson__android_complete.png`

#### Openings

Route: `/openings`, `/openings/eco/[letter]`. Search, ECO family chips, 3,149 openings with mini board, moves and code.

- Desktop board: `desktop/V3OpeningsCatalogue__{default,family}.png`
- App: `in-openings`; `out-openings`; `out-openings-eco` (family C)

#### Opening

Route: `/openings/[slug]`. Board with step controls and Play the Line, name, code and moves, idea paragraph, Play This Opening.

- Desktop board: `desktop/V3OpeningDetail.png`
- App: `in-opening-detail`; `out-opening-detail`

#### Opening guide and drill

Route: `/learn/openings`, `/learn/openings/drill/[slug]`. Play the line against automatic replies: 0 of 5 moves, Show the Move, Restart, In This Guide sheet.

- Desktop board: `desktop/V3LearnOpenings.png`
- App: `in-learn-openings`; `in-learn-openings-guide` (guide sheet); `in-opening-drill`; `out-learn-openings`; `out-opening-drill`

#### Learning from the legends

Route: `/learn/legends`. Long read: Watch, Guess, Play It Out, then four eras.

- Desktop board: `desktop/V3LearnLegends.png`
- App: `in-learn-legends`; `out-learn-legends`

### 3.8 Tournaments


#### Tournaments

Route: `/tournaments`, `?tab=live|upcoming|finished`. Three tabs with counts, rows with status tag, and the selected tournament's card (players bar, Open Lobby, Join, See Results).

- iPhone board: `iphone/V4iPhoneTournaments__{default,empty,error,free,loading}.png`
- Android board: `android/V4AndroidTournaments__{default,empty,error,free,loading}.png`
- Desktop board: `desktop/V4Tournaments__default.png` · `desktop/V4TournamentsEmpty__empty.png`
- Gallery: `tournaments__{list_default,list_empty,list_error,list_free,list_loading,list_signed_out,list_trial}.png`
- App: `in-tournaments` (none upcoming); `in-tournaments-finished`; `out-tournaments`; `out-tournaments-finished`

#### Join

Route: `/t/[slug]/join`. Invited-by line, position, starts in, format, clock, players; full, closed, late entry, paywalled, paused.

- Desktop board: `desktop/V4TournamentJoin__{closed,default,error,joined,joining,loading,not_found,paywalled,starting_soon}.png`
- Gallery: `tournaments__{join_closed,join_default,join_error,join_full,join_joined,join_joining,join_late_entry,join_loading,join_not_found,join_paused,join_paywalled,join_signed_out,join_starting_soon,join_trial}.png`

#### Lobby

Route: `/t/[slug]`. Countdown, invite link, round-one position, player list with seeds; host controls; delayed and started.

- Desktop board: `desktop/V4TournamentLobby__{host,joined,not_joined,started}.png`
- Gallery: `tournaments__{lobby_delayed,lobby_host,lobby_joined,lobby_not_joined,lobby_started,lobby_upcoming}.png`

#### Live arena

Route: `/t/[slug]`. Ends-in clock, Standings / Top Board switch, table with 2× streak tag, Find Match, searching, matched, Return to Game.

- iPhone board: `iphone/V4iPhoneTournamentLive__{ending_soon,idle,in_game,matched,not_participant,searching}.png`
- Android board: `android/V4AndroidTournamentLive__{ending_soon,idle,in_game,matched,not_participant,searching}.png`
- Desktop board: `desktop/V4TournamentLive__idle.png`
- Gallery: `tournaments__{live_banner_moved,live_closed,live_ending_soon,live_idle,live_in_game,live_maintenance,live_matched,live_not_participant,live_offline,live_searching,live_stress}.png`

#### Results

Route: `/t/[slug]/results`. Podium, your result and best game, Your Games / Standings.

- Desktop board: `desktop/V4TournamentResults__{default,no_games}.png`
- Gallery: `tournaments__{results_default,results_no_games,results_pending,results_watcher}.png`
- App: `in-tournament-results` (joined, played none); `out-tournament-results`

### 3.9 Profile, settings, membership

None of these but Connected Accounts is reachable on dev today: `account-v3` is off (§4). The gallery is the shipped code; use it.


#### Your profile

Route: `/@{username}`. Avatar, ratings line, Edit Profile, tabs Overview (rating graph by speed, recent games), Games, Stats, Milestones.

- iPhone board: `iphone/V4iPhoneProfile__{default__games,default__milestones,default__overview,default__stats,loading__games,loading__milestones,loading__overview,loading__stats,new_user__games,new_user__milestones,new_user__overview,new_user__stats,not_linked__games,not_linked__milestones,not_linked__overview,not_linked__stats}.png`
- Android board: `android/V4AndroidProfile__{default__games,default__milestones,default__overview,default__stats,loading__games,loading__milestones,loading__overview,loading__stats,new_user__games,new_user__milestones,new_user__overview,new_user__stats,not_linked__games,not_linked__milestones,not_linked__overview,not_linked__stats}.png`
- Desktop board: `desktop/V4Profile__default.png` · `desktop/V4ProfileGames__default.png` · `desktop/V4ProfileStats__default.png`
- Gallery: `account-profile__{default,loading,new_user,not_linked}.png`
- App: `in-profile-legacy` (old page, superseded: do not copy)

#### Another player's profile

Route: `/@{username}`. Challenge and a … menu, online dot with Watch Live, private and not-found forms, signed-out version with Sign In and Start Coaching.

- Desktop board: `desktop/V4ProfileOther__{loading,not_found,online,private,public,public__games,public__milestones,public__stats}.png` · `desktop/V4ProfileOtherGuest__{private,public,public__games,public__milestones,public__stats}.png` · `desktop/V4ProfilePrivate__private.png`
- Gallery: `account-profile__{guest_private,guest_public,not_found,online,private,public}.png`

#### Edit profile

Route: `/profile/edit`. Photo, display name, bio, country, who can see your profile; upload and save states.

- Desktop board: `desktop/V4ProfileEdit__{default,dirty,error,invalid,saved,saving,upload_error,uploading}.png`
- Gallery: `account-profile__{edit,edit_dirty,edit_error,edit_invalid,edit_saved,edit_saving,edit_upload_error,edit_uploading}.png`

#### Settings

Route: `/settings`. Grouped list: Play (Board, Pieces, Sounds and Voice, Training), App (Appearance, Notifications), Account (Account, Connected Accounts, Membership) with each current value.

- iPhone board: `iphone/V4iPhoneSettings.png`
- Android board: `android/V4AndroidSettings.png`
- Desktop board: `desktop/V4Settings.png`
- Gallery: `account-settings__{default,non_member,saved,saving,sync_failed}.png`

#### Board and pieces settings

Route: `/settings/board`, `/settings/pieces`. Live preview board, four themes (Graphite, Walnut, Sage, High Contrast), coordinates, last move, legal moves, move input, premoves; piece sets. `account-board-sheet` is the same form as a sheet during a game.

- iPhone board: `iphone/V4iPhoneSettingsBoard.png`
- Android board: `android/V4AndroidSettingsBoard.png`
- Desktop board: `desktop/V4SettingsBoard.png` · `desktop/V4SettingsPieces.png`
- Gallery: `account-settings__{board,pieces}.png` · `account-board-sheet__{after_game,default,live_game}.png`

#### Sounds, appearance

Route: `/settings/sounds`, `/settings/appearance`. Master volume, board sounds, low-time tick, coach voice and speed, test buttons; theme Light/Dark/Match System, Dim the Board in Dark Mode, Motion (Match System/Reduce/Full), language.

- Desktop board: `desktop/V4SettingsSounds__{autoplay_blocked,default,muted}.png` · `desktop/V4SettingsAppearance.png`
- Gallery: `account-settings__{appearance,sounds,sounds_autoplay_blocked,sounds_muted}.png`

#### Training settings

Route: `/settings/training`. Positions per day, new per day, batch time, day start, Grade for Me, time zone; Weakness Profile time controls and look-back (3, 6 or 12 months).

- Gallery: `account-training__{default,error,invalid,non_member,saved,saving,scope_limited,scope_updating}.png`

#### Notifications

Route: `/settings/notifications`. Push and email switch per event, daily reminder time, quiet hours; the ask-first prompt. Native push replaces the browser permission states.

- Desktop board: `desktop/V4SettingsNotifications__{denied,enabled,ios_install,push_off}.png` · `desktop/V3NotifPrompt__{ask,denied,granted,ios_install_first,waiting}.png`
- Gallery: `account-notify__{asking,denied,enabled,ios_install,push_off,tz_mismatch,unsupported}.png` · `account-notif-prompt__{ask,denied,granted,ios_install_first,waiting}.png`

#### Connected accounts

Route: `/settings/connected`. Chess.com card (username, ratings, last sync, Sync Now, Import New Games Every Day, Disconnect) and Lichess card (OAuth); all error forms.

- Desktop board: `desktop/V4SettingsConnected__{both_linked,default,li_connecting,li_denied,none_linked,not_found,private_games,rate_limited,sync_failed,syncing}.png` · `desktop/V4SettingsConnectedError__sync_failed.png`
- Gallery: `connected__{both_linked,both_linked_stress-1,default,li_connecting,li_denied,loading,none_linked,none_linked_chrome-marketing,not_found,private_games,rate_limited,sync_failed,syncing}.png`
- App: `in-settings-connected-linked` (Chess.com linked); `in-settings-connected` (none); `in-new-settings-connected` (none); `in-trial-settings-connected` (importing 212 / 480); `nonmember-settings-connected` (non-member, website header)

#### Account and deletion

Route: `/settings/account`. Email, password, Google, username (once every 30 days), display name and photo, who can see your games, cookie settings, data export, Delete Account. The delete sheet lists what goes and asks you to type the username.

- Desktop board: `desktop/V4SettingsAccount__{default,error,exporting,verifying_email}.png` · `desktop/V4DeleteAccount__{active_sub,default,deleted,deleting,error,typed}.png`
- Gallery: `account-delete__{account,account_error,account_exporting,account_verifying_email,active_sub,default,deleted,deleting,error,typed}.png`

#### Membership

Route: `/settings/membership`. Plan card with status tag for each of 12 states, what is included, billing history, Manage Billing.

- iPhone board: `iphone/V4iPhoneMembership__{active,active_yearly,cancelling,error,expired,free,legacy,loading,past_due,switching,trial,trial_cancelled}.png`
- Android board: `android/V4AndroidMembership__{active,active_yearly,cancelling,error,expired,free,legacy,loading,past_due,switching,trial,trial_cancelled}.png`
- Desktop board: `desktop/V4Membership__active.png` · `desktop/V4MembershipTrial__trial.png` · `desktop/V4MembershipCancelling__cancelling.png` · `desktop/V4MembershipPastDue__past_due.png` · `desktop/V4MembershipFree__free.png`
- Gallery: `account-membership__{active,active_yearly,cancelling,error,expired,free,lifetime,loading,past_due,paused,switching,trial,trial_cancelled}.png`

#### Switch plan, cancel

Route: dialogs on `/settings/membership`. Switch with the amount due today; cancel in steps: pause offer, reason, confirm, done.

- Desktop board: `desktop/V4PlanSwitch__{confirming,done,downgrade,error,loading_preview,preview,preview_unavailable,same_plan,trial}.png` · `desktop/V4CancelSub__{done,error,offer,paused,reason,submitting,trial_done,trial_offer}.png`
- Gallery: `account-plan-switch__{confirming,done,downgrade,error,loading_preview,preview,preview_unavailable,same_plan,trial}.png` · `account-cancel__{done,error,offer,paused,reason,submitting,trial_done,trial_offer}.png`

#### Email unsubscribe

Route: `/email/unsubscribe`. Web page opened from an email. Do not build.

- App: `out-email-unsubscribe` (redirects to sign-in on dev)

### 3.10 Pricing and paywall


#### Pricing

Route: `/pricing`, `?reason=required|ended`. Monthly/Yearly switch, the one plan with its seven features, How It Works, sticky trial button. Members see "Your membership".

- iPhone board: `iphone/V3iPhonePricing__{checkout_failed__monthly,checkout_failed__yearly,logged_in__monthly,logged_in__yearly,logged_out__monthly,logged_out__yearly,required__monthly,required__yearly,trial_used__monthly,trial_used__yearly}.png`
- Desktop board: `desktop/V3Pricing__logged_out.png` · `desktop/V3PaywallHard__{monthly,yearly}.png`
- Gallery: `p11-pricing__{already_member_plan-monthly,checkout_failed_plan-monthly,ended_plan-monthly,legacy_plan-monthly,lifetime_pending_plan-monthly,lifetime_plan-monthly,logged_in_plan-monthly,logged_out_plan-monthly,logged_out_plan-yearly,member_plan-monthly,not_configured_plan-monthly,payment_issue_plan-monthly,pending_plan-monthly,required_plan-monthly,resolving_plan-monthly,trial_used_plan-monthly}.png`
- App: `out-pricing`; `out-pricing-yearly`; `out-pricing-required` (redirected from a member page); `out-pricing-ended` (same picture as `out-pricing`); `nonmember-pricing`; `nonmember-home-redirect` (`/home` as a non-member); `nonmember-play-redirect` (`/play` as a non-member); `in-pricing` (member); `in-trial-pricing` (trial); `in-membership-legacy` (`/membership` lands here)

#### Soft paywall

Route: Play hub. Plan card shown in place when the membership has ended.

- Desktop board: `desktop/V3PaywallSoft__{limit_reached,sheet_open,under_limit}.png`
- Gallery: `p11-paywall-soft__{limit_reached,sheet_open,under_limit}.png`

### 3.11 Website pages

Marketing and legal pages. The apps open them in an in-app browser; only the URLs matter.


#### Blog

Route: `/blog`, `/blog/[slug]`, `/blog/category/[category]`, `/blog/author/[id]`, `/blog/editorial-policy`. Post list with categories, a post, an author, the editorial policy.

- Desktop board: `desktop/V3BlogIndex__{default,empty_category,loading}.png` · `desktop/V3BlogPost.png`
- Gallery: `p11-blog-index.png`
- App: `out-blog`; `out-blog-post`; `out-blog-category`; `out-blog-author`; `out-blog-editorial-policy`

#### Help and contact

Route: `/help`, `/contact`. Searchable questions in three groups; a contact form with a topic. `/docs/api` redirects to `/help`.

- Desktop board: `desktop/V3Help__{default,no_results}.png` · `desktop/V3Contact__{default,error,sending,sent}.png`
- Gallery: `p11-help.png` · `p11-contact.png`
- App: `out-help`; `out-contact`; `out-docs-api` (same as Help)

#### Legal

Route: `/terms`, `/privacy`, `/cookies`, `/licenses`. One layout with tabs and a contents list.

- Desktop board: `desktop/V3Legal.png`
- Gallery: `p11-legal.png`
- App: `out-terms`; `out-privacy`; `out-cookies`; `out-licenses`

#### Company

Route: `/about`, `/press`, `/careers`, `/community`. Static pages.

- Desktop board: `desktop/V3About.png`
- App: `out-about`; `out-press`; `out-careers`; `out-community`

## 4. What is missing or not what it seems

| Screen | What happened | Use instead |
|---|---|---|
| Profile, all settings except Connected Accounts, membership, account deletion | `account-v3` is off on dev for the test users (`GET /api/me` → `flags["account-v3"]: false`; defaults in `apps/web/lib/flags/registry/p10.ts:16`; `docs/decisions.md:624-626`). The routes answer 404, and `/profile` opens the old page | Gallery `account-*` |
| Sign in, sign up, verify, reset | `auth-v3` is off (`apps/web/lib/flags/registry/p11.ts:25`): dev shows Clerk's form and `/reset-password` is 404 | Gallery `p11-sign-in`, `p11-sign-up`, `p11-verify`, `p11-reset` |
| Legend lesson | No lesson is published on dev, so the player and its demo cannot open. `learn-lesson__*` are earlier shots of the Opera Game lesson (November 2026, Android 360 × 800 and iPhone 393 × 852, both 3x, light only) | Those plus the lesson boards |
| Legend practice start | Opening `/play/legend/<slug>` creates a game with `POST /api/games`; I blocked writes, so the shot shows "The game didn't start" | Gallery `learn-game` |
| Live tournament, lobby, join | Dev has only finished tournaments | Gallery `tournaments__*` |
| Matchmaking, challenge, live game, Mistake Bank session, puzzles | Not opened live: they join a queue or write data | Gallery `play-*`, `game`, `train-runner`, `train-puzzles` |
| "Renewal being confirmed" on the member's pricing page | The test members' period ended on 2026-12-17 | Gallery `p11-pricing__member_plan-monthly`, `account-membership__active` |
| Loading and error boards of `V4*Tournaments`, and `loading`/`not_linked` of `V4*Profile` | The board draws nothing special for that state | Gallery `tournaments__list_loading`, `tournaments__list_error`, `account-profile__loading`, `account-profile__not_linked` |
| A few gallery states look identical | The difference is a toast, a disabled button lower down or a behaviour (for example `account-training__saving`, `review__moment_ask`) | Compare the `__full` versions |

Not captured: iPad boards (69 `V3iPad*`/`V4iPad*` files; render them as below) and `/admin`.

## 5. Making more

The tools are in `REF/tools`. `capture.mjs` blocks every write to the site's API; only the socket token, live ticket and search calls pass.

```sh
cd ~/.config/replay-chess/build/native/ref/tools
node render-boards.mjs V3iPadPTrainHub,V3iPadLBank 4          # any boards by name, all states → boards/{iphone,android,ipad,desktop}
node render-boards.mjs V3iPhoneCoach 4 merge                  # same, and update the manifest
node capture.mjs jobs.json 3                                  # [{ out, theme, user?, jobs:[{ name, url, wait?, steps?, full? }] }]
./sheet.sh sheet.png 9 240 ../gallery/light/game__*.png       # one contact sheet of many PNGs
python3 build-index.py section3.md                            # §3 again; fails on names without a PNG, lists PNGs nobody claims
```

- `capture.mjs` with `user` (`pool21`, `A`, `R`, …) needs the main checkout's `apps/web/.env.test` loaded in the environment.
- Useful test users: `pool21` member with reviews and a full bank, `pool22` Chess.com linked with a ready Weakness Profile, `pool24` 677 games, `pool17` empty member, `pool18` trial with an import running, `R` no membership.
- Do not run `render-boards.mjs desktop` for everything: it writes 1,852 files (the game boards repeat 55 states each). `prune-desktop.mjs` removes the repeats.

## 6. What the apps need from the backend for these screens

No API change comes from this file. Two things on dev block building and testing against the real screens:

1. **Turn on `account-v3`** for the test users, then for everyone before a store build. It is a PostHog flag with the default in `apps/web/lib/flags/registry/p10.ts:16`. While it is off, profile, settings, membership and in-app account deletion answer 404, and Apple requires in-app deletion.
2. **Publish at least one lesson on dev** with `apps/web/scripts/lessons/build.ts`. The owner's accuracy review of the Opera Game lesson is still open there (`docs/decisions.md:495`, OD-7).
