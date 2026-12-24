# 00 · Index of the native specs

Written 2026-12-25 by the completeness critic. It covers specs 01 to 12 in this folder, `docs/route-map.md`, `docs/api/openapi.json`, the endpoint registry (`packages/contracts/src/http/registry`) and the routes under `apps/web/app`.

**Which file wins.** `docs/native/ARCHITECTURE.md` (rulings R1 to R21; read it again before you start, the owner changed R13 and R17 and added R20 and R21 on 25 Dec 2026), then the web code, then the specs. Corrections I made inside the specs are marked "(critic)"; §7 lists them.

**Base URL.** Production is `https://www.playchess.tech`, never the bare domain: the bare domain redirects, and the token is lost on the way.

Contents: 1 Screens · 2 Web pages the apps do not build · 3 Ten claims checked in the code · 4 Backend changes · 5 Owner decisions · 6 Not settled · 7 Corrections made in the specs

---

## 1. Screens

102 screens: 69 are P0, 30 are P1, 3 are P2.

- **P0**: the first store build does not ship without it. Each row gives the reason.
- **P1**: part of version 1.0. If it is late, hide its entry and add it in the first update.
- **P2**: opens the web page in an in-app browser, or comes later.

**Ids** are only for this file: SY system, AU sign in, ON onboarding, HM home, PL play, TN tournaments, TR train, LN learn, RV review and coach, PR profile and settings, PW paywall, HP help. `R` plus a number is always a ruling in `ARCHITECTURE.md`.

**Spec column**: file number, then section. **Endpoints**: written without the `/api` prefix; the shapes are in `01` §7 and Appendix A, and the new ones in §4 below. Every endpoint in the table exists in the registry of this worktree. **Member**: "member" means a non-member gets 402 `subscription_required`; "no" means any signed-in user, or no sign-in where `01` §7 says `public`.

**Pictures** are relative to `REF` = `~/.config/replay-chess/build/native/ref`. All states and warnings are in `06` §3. Each short form below matches at least one PNG (checked by script):

| Short form | Files |
|---|---|
| `P3:Queue`, `P4:Profile` | `REF/boards/iphone/V3iPhoneQueue*.png`, `REF/boards/iphone/V4iPhoneProfile*.png` |
| `PA3:Queue`, `PA4:Profile` | the same, and also `REF/boards/android/V3AndroidQueue*.png`, `…/V4AndroidProfile*.png` |
| `D3:SignIn`, `D4:Settings` | `REF/boards/desktop/V3SignIn*.png`, `…/V4Settings*.png` (content and states only, not the layout) |
| `G:home` | `REF/gallery/light/home*.png` and the same name in `REF/gallery/dark` (`learn-lesson` is light only) |
| `S:in-home` | `REF/app-light/in-home.png` and `REF/app-dark/in-home.png` (the running web app at phone width) |
| `F3:Home`, `F4:Profile` | `REF/fold/png/folded/V3HomeFolded*.png` and `REF/fold/png/open/V3HomeOpen*.png` |

When pictures differ: `S`, then `F3`/`F4` folded, then `P`/`PA` boards (`ARCHITECTURE.md` §3). The pieces and the move badges in the `S` pictures are the right art (R17, R20). The six tabs in every picture are not: the apps have five (R7).

| Id | Screen | Web route | Parent | Spec | Pictures | Endpoints | Member | Priority |
|---|---|---|---|---|---|---|---|---|
| | **App shell and system** | | | | | | | |
| SY1 | Launch and session gate | `/`, `/onboarding` resolver | root | 02 §4-6; 11 §3.2; 01 §7.1 | none (splash) | GET /me, GET /system/notice, GET /me/preferences, GET /socket-token | no | **P0** decides signed out, onboarding, app or paywall |
| SY2 | Tab shell, top bar, avatar menu | app layout | root | 05 §9.7 (critic note), §10, §16 (item 4); 07 §2 (badges) | S:in-account-menu, G:shell, F3:Home | GET /me, GET /me/badges | no (badges: member) | **P0** every screen sits in it |
| SY3 | Offline chip and offline state | `/offline` | global | 05 §9.7 (critic note), §12; 03 §4.1 | P3:Offline, G:p11-offline, S:out-offline, F3:Offline | none | no | **P0** phones lose the network all the time |
| SY4 | Maintenance screen and banner | `/maintenance` | global | 11 §12 | G:p11-maintenance, S:out-maintenance, F3:Maintenance | GET /system/notice | no | **P0** a 503 without it looks like a broken app |
| SY5 | Update required, new version row | none on the web | global | 11 §12; 01 §11.1 A1 | none: design from 05 §12 | GET /system/notice | no | **P0** the only way to retire an old build |
| SY6 | Error, not found, too many requests | `error.tsx`, 404, `/too-many-requests` | global | 05 §12; 02 §1.5 | P3:Error404, P3:Error500, G:p11-error-404, G:p11-error-500, S:in-not-found, S:out-too-many-requests, F3:RateLimited | none | no | **P0** every screen falls back to it |
| SY7 | Session ended sheet | sheet on any page | global | 02 §2.4 | D3:SessionExpired, F3:SessionExpired | GET /me | no | **P0** tokens are revoked from the web too |
| SY8 | Payment problem banner | shell banner | global | 02 §8.5 | G:shell__payment_page, D3:PaymentFailed, F3:PaymentFailed | GET /billing/membership | no | **P1** explains a lapse; the paywall covers the hard case |
| SY9 | Analytics consent | cookie bar | global sheet | 11 §13 | P3:Cookie, G:p11-consent, F3:CookieConsent | GET /consent, PUT /consent | no | **P0** no analytics before a choice; P2 if v1 ships without analytics |
| SY10 | AI consent sheet | none on the web | sheet before the first coach question | ARCHITECTURE R16; 12 §8 item 2; 08 §13.7 (critic) | none: design from 05 §10 | GET /me/preferences, PATCH /me/preferences | member | **P0** both stores ask for it; the server refuses the coach without it |
| SY11 | Notification pre-prompt | dialog | sheet | 10 §9.6; 11 §7.3 | G:account-notif-prompt, D3:NotifPrompt, F3:NotifPrompt | PATCH /me/preferences, POST /me/push-devices | no | **P1** useless before APNs and FCM keys exist |
| SY12 | Report sheet (player, game, mistake, puzzle, coach answer) | dialogs | sheet | 11 §10.8; 07 §2; 08 §13.7 (critic) | none: design from 05 §10 | POST /reports | no (mistake and puzzle: member) | **P0** Apple 1.2 and Google's AI-content rule |
| SY13 | Search (players, games, openings, legends) | command palette | top bar of Home and Learn | 09 §7 | D3:CommandPalette, F3:CommandPalette | GET /search, GET /me/search, GET /me/players/search | no | **P1** every result can also be reached by browsing |
| | **Sign in** | | | | | | | |
| AU1 | Welcome, signed out | `/` | root when signed out | 02 §3.2, §6.1; 12 §6.4 | P3:Landing, G:p11-landing, S:out-landing, F3:Landing | none | no | **P0** first screen of the app; not the marketing page |
| AU2 | Sign in | `/sign-in` | Welcome | 02 §3.2, §3.5, §3.7 | P3:SignIn, G:p11-sign-in, F3:SignIn | Clerk SDK, then GET /me | no | **P0** no account, no app |
| AU3 | Code entry (new device, e-mail code) | `/sign-up/verify`, sign-in factor | Sign in, Sign up | 02 §3.2, §3.3 | G:p11-verify, D3:VerifyEmail, F3:VerifyEmail | Clerk SDK | no | **P0** password sign-in on a new device stops here |
| AU4 | Sign up | `/sign-up` | Welcome | 02 §3.3 | P3:SignUp, G:p11-sign-up, F3:SignUp | Clerk SDK, then GET /me | no | **P0** no account, no app |
| AU5 | Reset password | `/reset-password` | Sign in | 02 §3.4 | G:p11-reset, D3:ResetPassword, F3:ResetPassword | Clerk SDK | no | **P0** a locked-out member cannot fix it elsewhere in the app |
| AU6 | Step-up ("Confirm it's you") | Clerk dialog | sheet | 02 §2.6; 11 §8.1 | none: Clerk's own UI or 05 §10 | Clerk SDK | no | **P0** account deletion needs it |
| AU7 | Sign out | `/sign-out` | Settings, avatar menu | 02 §10.1 | S:in-account-menu | DELETE /me/push-devices, then Clerk SDK | no | **P0** must clear the member's data and this phone's push token |
| | **Onboarding** | | | | | | | |
| ON1 | Welcome | `/onboarding/welcome` | Onboarding | 11 §3.4 | P3:OnbWelcome, G:onboarding-welcome, S:nonmember-onboarding-welcome, F3:OnbWelcome | PATCH /me/onboarding | no | **P0** first step of the flow |
| ON2 | Link accounts | `/onboarding/link` | Onboarding | 11 §3.5, §4 | P3:OnbLink, G:onboarding-link, S:nonmember-onboarding-link, F3:OnbLink | POST /accounts/chesscom/lookup, POST /accounts/chesscom, POST /accounts/lichess/exchange, GET /accounts | no | **P0** the coach needs games; Chess.com works today, Lichess waits for the exchange route |
| ON3 | Is this you? | `/onboarding/confirm` | Onboarding | 11 §3.6 | P3:OnbPreview, G:onboarding-confirm, F3:OnbPreview | GET /accounts/{provider}/preview | no | **P1** only reached from a Lichess link; without it go on to Level |
| ON4 | Level | `/onboarding/level` | Onboarding | 11 §3.7 | P3:OnbRating, G:onboarding-level, S:nonmember-onboarding-level, F3:OnbRating | PATCH /me/onboarding | no | **P0** sets the start rating that picks bots and puzzles |
| ON5 | Goals | `/onboarding/goals` | Onboarding | 11 §3.8 | P3:OnbGoals, G:onboarding-goals, S:nonmember-onboarding-goals, F3:OnbGoals | PATCH /me/onboarding | no | **P0** sets the daily plan |
| ON6 | Plan, with "Not Now" | `/onboarding/plan` | Onboarding | 11 §3.9; 02 §9.4-9.6 | P3:OnbPlan, G:onboarding-plan, S:nonmember-onboarding-plan, F3:OnbPlan | POST /billing/iap/apple, POST /billing/iap/google, PATCH /me/onboarding | no | **P0** purchase entry; see §6 item 1 for "Not Now" |
| ON7 | Activating | `/onboarding/activating`, `/checkout/activating` | Onboarding, Paywall | 11 §3.10; 02 §9.4 | P3:OnbActivating, G:onboarding-activating, G:activating, F3:OnbActivating | GET /billing/activation, POST /billing/refresh, GET /me | no | **P0** the state between the store's answer and ours; no polling needed for store purchases |
| ON8 | All set | `/onboarding/done` | Onboarding | 11 §3.11, §3.12 | P3:OnbDone, G:onboarding-done, F3:OnbDone | GET /import/status, PATCH /me/onboarding | no | **P0** end of the flow; shows the import |
| | **Home** | | | | | | | |
| HM1 | Home | `/home` | Home tab root | 07 §3 | S:in-home, S:in-home-real-imports, S:in-new-home, S:in-trial-home, G:home, F3:Home, D3:Home | GET /home, GET /me/badges, GET /import/status | member | **P0** first tab; a non-member sees the paywall card in place (R12) |
| | **Play** | | | | | | | |
| PL1 | Play hub: Legend, Bot, Friend, Online | `/play` | Play tab root | 10 §2 | PA3:PlayHub, G:play-hub, S:in-play, S:in-play-legend, S:in-play-bot, S:in-play-friend, S:in-play-online, F3:PlayHub | GET /play/hub, GET /positions, POST /games, POST /challenges, PATCH /me/preferences | member (bot tab: see §6 item 1) | **P0** starts every game |
| PL2 | Finding an opponent, no opponent | `/play/online` | Play, no tab bar | 10 §4.1-4.5; 03 §15 | PA3:Queue, G:play-queue, D3:NoOpponent, F3:Queue, F3:NoOpponent | socket `queue:join`, `queue:leave` | member | **P0** online play is a main feature |
| PL3 | Match found | `/play/online` | Play, no tab bar | 10 §4.4; 03 §15.2 | PA3:MatchFound, G:play-match, F3:MatchFound | socket `queue:matched` | member | **P0** part of the queue |
| PL4 | Challenge link, waiting | `/play/friend/{code}` | Play, no tab bar | 10 §5.1; 03 §16.2 | G:play-challenge, D3:ChallengeShare, F3:ChallengeShare | GET /challenges/{code}, DELETE /challenges/{code} | member | **P0** inviting a friend is a main feature |
| PL5 | Accept a challenge | `/join/{code}` | link | 10 §5.2; 03 §16.3 | G:play-accept, D3:ChallengeAccept, S:out-join-unknown-code, F3:ChallengeAccept, F3:ChallengeAcceptGuest | GET /challenges/{code}, POST /challenges/{code}/accept, POST /challenges/{code}/decline | public to read, member to accept | **P0** friends arrive by this link |
| PL6 | Shared position | `/s/{code}` | link | 10 §6.1; 08 §9 | G:play-share, D3:PositionShare, S:out-shared-position-unknown, F3:PositionShare | GET /shared-positions/{code}, POST /games, POST /challenges, DELETE /shared-positions/{code} | public to read, member to play | **P1** the web page opens in the browser meanwhile |
| PL7 | Share Position sheet | dialog | game over, practice, review | 10 §6.2 | none: design from 05 §10 | POST /shared-positions | member | **P1** extra way to share; the link of PL4 covers friends |
| PL8 | Legend practice start | `/play/legend/{slug}` | Play, Learn | 10 §3; 09 §6 | S:in-play-legend-position-start-error, G:learn-game__study, F3:TryPosition | GET /play/legend/{slug}/resume, POST /games | member | **P0** the product's own feature: play on from a famous game |
| PL9 | Live game (friend, online, arena) | `/game/{ref}` | Play, no tab bar | 03 §4-14, §20; 10 §7 | PA3:Game__, PA3:GameDrawOffer, G:game__, F3:Game, F3:StudyPhase, F3:GameReconnecting | GET /games/{ref}, GET /socket-token, socket `game:*` | member; an open game stays playable after a lapse | **P0** the core of the app |
| PL10 | Bot game | `/game/{ref}` | Play, no tab bar | 04 §3-6; 03 §13 | PA3:Game__bot, G:game__bot, F3:GameBot | GET /games/{ref}, POST /games/{ref}/checkpoint, POST /games/{ref}/complete | member (see §6 item 1) | **P0** runs on the phone; the server only stores and checks it |
| PL11 | Legend practice game | `/game/{ref}` | Play, Learn | 09 §6; 04 §5 | PA3:TryGame, G:learn-game, F3:TryGame, F3:TryGameOver | GET /games/{ref}, POST /games/{ref}/checkpoint, POST /games/{ref}/complete | member | **P0** the game that PL8 starts |
| PL12 | Game over | `/game/{ref}` | the game | 10 §7; 03 §13.6; 08 §4 | PA3:GameOver, G:game-over, G:game__over_, S:in-game-finished, S:in-game-finished-legend, F3:GameOver, F3:RematchOffer | GET /review/{ref}/status, POST /review/{ref}/analyse, GET /games/{ref}/pgn, POST /challenges | member | **P0** leads from every game to the review |
| PL13 | Watch a game, live list | `/game/{ref}` | profile, game over, arena | 03 §11.6, §18; 10 §7.6 | D3:Spectate, G:game__spectate, F3:Spectate | GET /games/{ref}, socket `game:spectate`, `live:list` | member | **P1** the game screen in another role |
| PL14 | In-game board sheet | sheet | any game | 11 §5.7 | G:account-board-sheet | PATCH /me/preferences | no | **P1** Settings covers it |
| | **Tournaments (opened from Play and Home)** | | | | | | | |
| TN1 | List | `/tournaments` | Play, Home | 10 §8.2 | PA4:Tournaments, G:tournaments__list, S:in-tournaments, S:in-tournaments-finished, F4:Tournaments | GET /tournaments, GET /me/tournaments | no | **P1** dev has only finished arenas; entry row hidden while the list is empty |
| TN2 | Join card | `/t/{slug}/join`, `/join-tournament/{code}` | list, link | 10 §8.3 | D4:TournamentJoin, G:tournaments__join, F4:TournamentJoin | GET /tournaments/{slug}, GET /tournaments/{slug}/me, GET /tournament-invites/{code}, POST /tournaments/{slug}/participants | public to read, member to join | **P1** with TN1 |
| TN3 | Lobby, with host controls | `/t/{slug}` | join | 10 §8.4; 03 §17 | D4:TournamentLobby, G:tournaments__lobby, F4:TournamentLobby | GET /tournaments/{slug}/participants, DELETE /tournaments/{slug}/participants/me, POST /tournaments/{slug}/start, socket `tournament:*` | no | **P1** with TN1 |
| TN4 | Live arena | `/t/{slug}` | lobby | 10 §8.5; 03 §17 | PA4:TournamentLive, G:tournaments__live, F4:TournamentLive | GET /tournaments/{slug}/standings, POST /tournaments/{slug}/end, socket `tournament:*` | no to watch, member to play | **P1** with TN1 |
| TN5 | Results | `/t/{slug}/results` | arena, list | 10 §8.6 | D4:TournamentResults, G:tournaments__results, S:in-tournament-results, F4:TournamentResults | GET /tournaments/{slug}/results, GET /tournaments/{slug}/results/me | no | **P1** with TN1 |
| | **Train** | | | | | | | |
| TR1 | Train hub | `/train` | Train tab root | 07 §4 | PA3:TrainHub, G:train-hub, S:in-train, S:in-train-heavy, S:in-new-train, F3:TrainHub, F3:TrainHubDone | GET /train/today, PATCH /train/prefs | member | **P0** a tab root |
| TR2 | Mistake Bank | `/train/bank` | Train hub | 07 §5 | PA3:MistakeBank, PA3:Bank__, G:train-bank, S:in-bank, S:in-bank-filter, S:in-bank-row-menu, S:in-new-bank, F3:MistakeBank, F3:BankEmpty | GET /train/bank, DELETE /train/cards/{ref}, POST /train/sessions | member | **P0** training on your own mistakes is the main promise |
| TR3 | Session runner (daily, bank, weakness, practice) | `/train/bank/session`, `/train/session/{ref}` | Train, no tab bar | 07 §6-9 | D3:BankSession, G:train-runner, F3:BankSession | POST /train/sessions, GET /train/sessions/{ref}, POST /train/attempts, POST /train/cards/{ref}/skip, POST /train/sessions/{ref}/end, POST /coach/hint | member | **P0** the core loop; works offline through the outbox |
| TR4 | Puzzles and theme picker | `/train/puzzles` | Train hub | 07 §6, §7.8 | PA3:Puzzle, G:train-puzzles, F3:PuzzleSolve, F3:PuzzleThemes | GET /train/themes, POST /train/sessions, POST /train/sessions/{ref}/extend, POST /train/attempts | member | **P0** the daily plan contains puzzles |
| TR5 | Opening lines session | `/train/session/{ref}` | Train hub | 07 §7.10 | G:train-runner | POST /train/sessions, POST /train/attempts | member | **P1** a second runner; hide the plan step until it is there |
| TR6 | Session summary | `/train/session/{ref}/summary` | runner | 07 §10 | G:train-summary, D3:SessionSummary, F3:SessionSummary, F3:SessionPerfect | GET /train/sessions/{ref} | member | **P0** end of every session |
| TR7 | Weakness Profile | `/train/weakness` | Train hub, Home | 07 §11.1-11.4 | PA3:WeaknessProfile, G:weakness, S:in-weakness-ready, S:in-weakness-insufficient, F3:WeaknessProfile, F3:WeaknessComputing | GET /train/weakness, POST /train/weakness/recompute, POST /train/weakness/seen | member | **P0** promised on the plan step ("Week 1") |
| TR8 | Weakness drill sheet | `/train/weakness/{pattern}` | Weakness Profile | 07 §11.5 | G:weakness__drill, S:in-weakness-drill, F3:WeaknessDrill | POST /train/sessions | member | **P0** without it the profile leads nowhere |
| TR9 | Streak and milestones | blocks and toasts | Home, Train, profile | 07 §12; 11 §10.5 | S:in-train-heavy, G:account-profile__default | GET /me/milestones | no | **P1** motivation, not needed to train |
| | **Learn** | | | | | | | |
| LN1 | Legends | `/legends` | Learn tab root | 09 §5.1 | S:in-legends, S:out-legends-filter, G:learn-catalogue, F3:LegendsCatalogue, F3:LegendsEmpty | GET /legends | no | **P0** free content: gives a non-member and App Review something to use |
| LN2 | Legend | `/legends/{slug}` | Legends | 09 §5.2 | S:in-legend-detail, S:out-legend-detail, F3:LegendDetail | GET /catalog/legends/{slug}, GET /learn/progress | no | **P0** with LN1 |
| LN3 | Legend positions | `/legends/positions` | Learn row | 09 §5.3 | S:in-legend-positions, S:out-legend-positions-filter, F3:TryCatalogue | GET /positions | no | **P0** finds the position for PL8 |
| LN4 | Legend position | `/legends/positions/{slug}` | positions, legend | 09 §5.4 | P3:TryPosition, S:in-legend-position, S:out-legend-position, F3:TryPosition | GET /positions/{slug} | no; Play is member | **P0** starts PL8 |
| LN5 | Guide: learning from legends | `/learn/legends` | Learn row | 09 §5.5 | S:in-learn-legends, F3:LearnLegends | GET /catalog/lessons, GET /learn/progress | no | **P1** leads to lessons, and none is published |
| LN6 | Lesson player | `/learn/lessons/{slug}` | legend, guide, plan | 09 §5.6, §5.7; 04 §8.3 | PA3:Lesson, G:learn-lesson, F3:LessonPlayer, F3:LessonGuess | GET /learn/lessons/{slug}, POST /learn/lessons/{slug}/progress | member | **P1** 0 lessons on dev; the owner's accuracy review is open (06 §6) |
| LN7 | Lesson complete | `/learn/lessons/{slug}/complete` | lesson player | 09 §5.8 | D3:LessonComplete, G:learn-lesson__android_complete, F3:LessonComplete | POST /learn/lessons/{slug}/progress | member | **P1** ships with LN6 |
| LN8 | Openings, family filter, search | `/openings`, `/openings/eco/{letter}` | Learn row | 09 §5.9 | S:in-openings, S:out-openings-eco, F3:OpeningsCatalogue | GET /openings, GET /openings/index | no | **P0** free content for everybody |
| LN9 | Opening | `/openings/{slug}` | Openings | 09 §5.10 | S:in-opening-detail, F3:OpeningDetail | GET /openings/{slug}, POST /games | no; Play is member | **P0** with LN8 |
| LN10 | Guide: openings | `/learn/openings` | Learn row | 09 §5.11 | S:in-learn-openings, S:in-learn-openings-guide, F3:LearnOpenings | GET /learn/progress | no | **P1** static guide; the drill can be reached from LN9 |
| LN11 | Opening drill | `/learn/openings/drill/{slug}` | Opening, guide | 09 §5.10; 04 §8.2 | S:in-opening-drill, S:out-opening-drill | POST /learn/openings/{slug}/drill | no to try, member to save | **P1** practice on top of the catalogue |
| | **Review and coach** | | | | | | | |
| RV1 | My games, with filters | `/games` | Review tab root | 08 §12 | S:in-games, S:in-games-filter, S:in-games-heavy, S:in-new-games, G:games, F3:GamesArchive, F3:GamesArchiveFilters | GET /me/games, POST /me/games/review-batch, GET /me/games/export.pgn | member; lapsed with `review-lapsed-read` | **P0** a tab root and the way to every review |
| RV2 | Review: summary and moves | `/review/{ref}` | My games, Home, push | 08 §5 | PA3:Review__summary, G:review, S:in-review-summary, S:in-review-clean, S:in-review-menu, F3:ReviewSummary, F3:ReviewClean | GET /review/{ref}, GET /review/{ref}/pgn | member; lapsed with the flag | **P0** the reason people pay (R18: web phone layout) |
| RV3 | Review: key moments | `/review/{ref}` | review | 08 §6 | PA3:Review__moment, G:review__moment, S:in-review-moment1 | PATCH /review/{ref}/progress, PATCH /review/{ref}/moments/{ply}, POST /review/{ref}/complete | member | **P0** the lesson part of a review |
| RV4 | Review: analysing, failed, skipped | `/review/{ref}` | review | 08 §5.3, §5.4 | PA3:Review__analysing, G:review__analysing, S:in-review-not-analysed, F3:ReviewAnalysing, F3:ReviewFailed | GET /review/{ref}/status, POST /review/{ref}/analyse, POST /review/{ref}/retry | member | **P0** every fresh review passes through it |
| RV5 | Review complete | `/review/{ref}/complete` | review | 08 §7 | G:review-complete, S:in-review-complete, F3:ReviewComplete, F3:RvComplete | GET /review/{ref}/complete | member; lapsed with the flag | **P0** end of the review; fills the Mistake Bank |
| RV6 | Share a review | `/review/{ref}/share` | review, complete | 08 §8 | G:review-share, S:in-review-share, F3:RvShare | POST /review/{ref}/share, PATCH /share/{code}, DELETE /share/{code} | member to create, owner to change | **P1** growth feature, not needed to learn |
| RV7 | A shared review | `/r/{code}` | link | 08 §8, B7 | S:out-shared-review-expired | GET /share/{code} | no | **P2** opens in the browser until the endpoint is live |
| RV8 | You vs the legend | `/review/{ref}/legend` | review of a legend game | 08 §10 | G:compare, S:in-review-legend-game, F3:LegendCompare, F3:TryCompare | GET /review/{ref}/legend, POST /review/{ref}/legend/compute | member; lapsed with the flag | **P1** the pay-off of PL11; first after the P0 set |
| RV9 | Coach about a game | `/review/{ref}/coach` | review, game over, session | 08 §13 | PA3:Coach, G:coach, S:in-review-coach, S:in-coach-expanded, F3:CoachSuggested, F3:CoachStreaming | GET /coach/context, GET /coach/threads/{ref}/messages, POST /coach/messages, POST /coach/messages/{ref}/retry, GET /coach/messages/{ref}, POST /coach/messages/{ref}/stop, POST /reports | member | **P0** sold on the plan step |
| RV10 | Coach, general | `/coach` | Review, Home | 08 §13 | S:in-coach, F3:CoachTyping | GET /coach/context, GET /coach/suggestions, POST /coach/messages, POST /coach/messages/{ref}/feedback | member | **P1** same screen as RV9 without a board |
| RV11 | Practice against the engine | `/practice` | review, coach, bank | 08 §11; 04 §7 | G:practice, S:in-practice-game, S:in-practice-fen, S:in-practice-illegal, F3:Practice | GET /practice/context, POST /coach/hint | member | **P1** needs the native engine of PL10 |
| | **Profile and settings (opened from the avatar)** | | | | | | | |
| PR1 | Your profile: Overview, Games, Stats, Milestones | `/profile`, `/@{me}` | avatar | 11 §10.1-10.5 | PA4:Profile, G:account-profile, F4:Profile, F4:ProfileGames, F4:ProfileStats | GET /me/profile/overview, GET /me/stats, GET /me/rating-history, GET /me/milestones, GET /me/games | no | **P0** Overview is P0; the other three tabs may follow |
| PR2 | Another player: public, private, not found | `/@{username}`, `/u/{username}`, `/p/{username}` | player names, search, link | 11 §10.1, §10.6; 10 §10 | D4:ProfileOther, G:account-profile__public, G:account-profile__private, G:account-profile__not_found, F4:ProfileOther, F4:ProfilePrivate | GET /players/{username}, GET /players/{username}/me, GET /players/{username}/stats, GET /players/{username}/games, POST /me/blocks, POST /reports, GET /players/{username}/rating-history, GET /players/{username}/milestones | no | **P1** block and report must also be reachable from the game screen (P0 there) |
| PR3 | Edit profile | `/profile/edit` | profile | 11 §10.7 | D4:ProfileEdit, G:account-profile__edit, F4:ProfileEdit | GET /me/profile, PATCH /me/profile, POST /me/avatar/upload-url | no | **P1** can be edited on the web meanwhile |
| PR4 | Settings list | `/settings` | avatar menu, profile | 11 §5.1 | PA4:Settings, G:account-settings, F4:SettingsAppearance | GET /me/preferences | no | **P0** way to every setting |
| PR5 | Board, Pieces | `/settings/board`, `/settings/pieces` | Settings | 11 §5.2, §5.3 | PA4:SettingsBoard, D4:SettingsPieces, G:account-settings__board, G:account-settings__pieces, F4:SettingsBoard, F4:SettingsPieces | PATCH /me/preferences | no | **P0** one piece set, so Pieces can be a section of Board |
| PR6 | Sounds, voice, haptics | `/settings/sounds` | Settings | 11 §5.4; 05 §11 | D4:SettingsSounds, G:account-settings__sounds, F4:SettingsSounds | PATCH /me/preferences | no | **P0** players mute sounds first |
| PR7 | Appearance | `/settings/appearance` | Settings | 11 §5.5; 05 §11 | D4:SettingsAppearance, G:account-settings__appearance | PATCH /me/preferences | no | **P0** light and dark |
| PR8 | Training | `/settings/training` | Settings | 11 §5.6 | G:account-training | GET /train/prefs, PATCH /train/prefs, PATCH /accounts/{provider} | member | **P1** defaults are sensible |
| PR9 | Notifications | `/settings/notifications` | Settings | 11 §7; 10 §9.6 | D4:SettingsNotifications, G:account-notify, F4:SettingsNotifications | GET /me/push-subscriptions, POST /me/push-devices, DELETE /me/push-devices, POST /me/push-subscriptions/{id}/test, PATCH /me/preferences | no | **P1** with SY11 |
| PR10 | Connected accounts | `/settings/connected` | Settings | 11 §6, §4 | D4:SettingsConnected, G:connected, S:in-settings-connected, S:in-settings-connected-linked, F4:SettingsConnected | GET /accounts, POST /accounts/{provider}/sync, PATCH /accounts/{provider}, DELETE /accounts/{provider}, POST /import/{ref}/retry, GET /import/status | no; sync is member | **P0** imports feed the review and the bank |
| PR11 | Account: e-mail, password, username, privacy, export | `/settings/account` | Settings | 11 §8.1-8.4; 02 §10.2, §10.4 | D4:SettingsAccount, G:account-delete__account, F4:SettingsAccount | GET /usernames/availability, PATCH /me/username, POST /me/export, GET /me/export, GET /me/export/download, PATCH /me/profile | no | **P0** export may follow in an update |
| PR12 | Delete account | dialog | Account | 11 §8.5; 02 §10.3 | D4:DeleteAccount, G:account-delete, F4:DeleteAccount | GET /me/deletion-preview, DELETE /me | no | **P0** Apple 5.1.1(v) and Google Play |
| PR13 | Blocked players | none on the web | Settings, Support group | 11 §10.8 | none: design from 05 §10 | GET /me/blocks, DELETE /me/blocks/{username} | no | **P0** a block must be reversible (Apple 1.2) |
| PR14 | Membership | `/settings/membership`, `/membership` | Settings | 11 §9; 02 §8, §9 | PA4:Membership, G:account-membership, F4:Membership, F4:MembershipPastDue | GET /billing/membership, GET /billing/details, POST /billing/refresh | no | **P0** shows who bills it and opens the store's manage screen |
| PR15 | Switch plan, cancel, pause (web-bought only) | sheets | Membership | 11 §9.3; 02 §8.4, §9.6 | D4:PlanSwitch, D4:CancelSub, G:account-plan-switch, G:account-cancel, F4:CancelSub | POST /subscription/cancel, POST /subscription/resume, POST /subscription/pause | no | **P1** web members can do it on the site meanwhile; no switch on iOS |
| | **Paywall, help, legal** | | | | | | | |
| PW1 | Paywall and prices | `/pricing` | any member feature, Plan step | 02 §8.1, §9.4-9.6; 11 §9 | P3:Pricing, G:p11-pricing, D3:PaywallHard, F3:Pricing, F3:PaywallHard | POST /billing/iap/apple, POST /billing/iap/google, GET /billing/membership | no | **P0** no price without the store's own string; whole screen behind `RC_STORE_PURCHASES` |
| PW2 | Paywall card in place | `RenewSheet`, limits | inside member screens | 02 §8.1; 08 §13.11; 05 §10.3 | D3:PaywallSoft, G:p11-paywall-soft, F3:PaywallSoft | GET /me | no | **P0** R12 |
| HP1 | Help | `/help` | Settings | 11 §11.1 | D3:Help, S:out-help, F3:Help | GET /help | no | **P1** a web view of `/help` is enough for the first build |
| HP2 | Contact | `/contact` | Settings, errors | 11 §11.2 | D3:Contact, S:out-contact, F3:Contact | POST /contact | no | **P0** signed out: the mail composer |
| HP3 | Terms, Privacy, Cookies | `/terms`, `/privacy`, `/cookies` | Settings, sign up, paywall | 11 §11.3 | S:out-terms, S:out-privacy, S:out-cookies, F3:Legal | none | no | **P0** in-app browser; the links must be on the purchase screen |
| HP4 | Licences | `/licenses` | Settings | 04 §11.6; 12 §6.10 | S:out-licenses | none | no | **P0** native list: Chal, fonts, Lichess data and the libraries used |
| HP5 | How we grade | `/how-we-grade` | review menu | 11 §11.3 | S:out-how-we-grade, F3:HowWeGrade | none | no | **P2** in-app browser |
| HP6 | Blog article | `/blog/{slug}` | legend, position | 09 §5.2 | S:out-blog-post, F3:BlogPost | none | no | **P2** in-app browser |

Two flows without a screen of their own, both P0 with links and P1 with push: opening a universal link (`10` §11, `09` §9, `07` §14, `11` §1; one parser, `AppRoute`), and a tap on a push (`10` §9.2, then `POST /push/clicked`).

---

## 2. Web pages the apps do not build

| Web route | In the apps |
|---|---|
| `/about`, `/blog*`, `/careers`, `/community`, `/press`, `/docs/api` | in-app browser when something links there |
| `/` as a marketing page, `/email/unsubscribe`, `/admin/*`, `/checkout/*`, `/sign-in*`, `/sso-callback` | never claimed as app links; they stay in the browser |
| `/queue`, `/challenge/new`, `/membership`, `/profile/{ref}`, `/u/*`, `/p/*`, `/tournaments/{slug}`, `/join-tournament/{code}`, `/position/{ref}`, `/analysis/{id}`, `/tournament/{ref}`, `/legacy/*` | old or short paths. `10` §2.7 and §11.1 say which the parser maps; the rest opens in the browser |
| Install and update prompts of the web app, keyboard shortcuts sheet, command palette | web only. The palette's search is SY13 |

Endpoints the apps never call: `GET /accounts/lichess/start` and `/callback`, `POST /me/push-subscriptions`, `POST /checkout`, `POST /billing/portal`, `POST /subscription/payment-method`, `POST /email/unsubscribe`, `POST /feedback` (it serves the web's 500 page), `GET /return-target`, `GET /customer-portal`, `GET /profile/{ref}`, `GET /subscription`, `POST /session/clear`, and everything under `/chess`, `/matchmaking`, `/tournament` (singular), `/legacy`, `/admin`, `/cron`, `/internal`, `/webhook`.

---

## 3. Ten claims checked in the code

Checked by reading the code at commit `d1837f2e`. Nothing was run with a real Bearer token.

| # | Claim | Result | Evidence |
|---|---|---|---|
| 1 | Every API route accepts `Authorization: Bearer` | **True by the code, not yet by a live call** | `apps/web/middleware.ts:88`; `apps/web/lib/auth/viewer.ts:643` uses `auth()`; no `authorizedParties` anywhere; the cross-site guard skips requests without cookies (`apps/web/lib/auth/route-classes/rules.ts:79-88`) |
| 2 | Bot games run on the client | **True.** The server creates the game, stores checkpoints, and replays and judges the moves on `complete` | `apps/web/features/game/local/useLocalGame.ts`, `apps/web/lib/games/complete-bot-game.server.ts:107` |
| 3 | Puzzle and bank moves are judged on the client | **True.** FSRS dates, puzzle rating and daily caps are the server's | `apps/web/features/train/validate.ts:131`, `apps/web/lib/train/attempts.server.ts` |
| 4 | The socket wants protocol 2 as a number, and lets a client connect without an `Origin` header | **True.** `"2"` as text is refused | `apps/web-socket/src/server/handshake.ts:82-86`, `apps/web-socket/src/config/env.ts:220-224` |
| 5 | Several screens have no JSON endpoint | **True at that commit**: play hub, review complete, legend, lesson list and payload, own profile, Lichess preview, training settings, blocked list, shared review | loaders called only from pages; the fixes are N1, N4, N6, N7, N8, N26, N27 and N29 in §4 |
| 6 | Push storage is Web Push only | **True at that commit** | `packages/db/prisma/schema.prisma:2484`, `packages/contracts/src/http/notifications.ts:22-28` |
| 7 | The contact form refuses apps | **True at that commit** (BotID) | `apps/web/app/api/contact/route.ts:45-47` |
| 8 | Lichess linking needs browser cookies | **True** | `apps/web/lib/accounts/lichess-oauth.ts:48-114` |
| 9 | A non-member can finish onboarding and play bots | **False.** `POST /games` answers 402, and `PATCH /me/onboarding {complete:true}` answers 409 `plan_required` | `packages/contracts/src/http/registry/games.ts:20`, `02` §6.2; see §6 item 1 |
| 10 | App links need only two files | **False.** The scanner rule answers 404 for `/.well-known/assetlinks.json` before any route runs, and the bare domain answers 307 for both files | `apps/web/lib/auth/route-classes/index.ts:40-41`; live check of `playchess.tech` on 24 Dec 2026 |

---

## 4. Backend changes for native, one list

**State** is what I saw in this worktree on 25 Dec 2026 at 00:10. None of it is committed, and I did not run or review it. "Code" = route or logic is written. "Contract" = types and registry entry only. "Open" = nothing seen. Other agents are working on these files, so check `git status` before you rely on a row.

Paths: `web/` = `apps/web/`, `CT/` = `packages/contracts/src/http/`, `WK/` = `apps/analysis-worker/src/`, `WS/` = `apps/web-socket/src/`.

### 4.1 Needed before the first store build

| # | Change | Files | Detail | State |
|---|---|---|---|---|
| N1 | `GET /api/play/hub`: positions, rated slugs, position of the day, ratings, live game, server time | `web/app/api/play/hub/route.ts`, `CT/play-hub.ts` | `10` B1 | Code |
| N2 | `GET /api/play/legend/{slug}/resume` → `{gameRef or null}`. `POST /api/games` with reason `new` or `next` also reuses the open legend game | `web/app/api/play/legend/[slug]/resume/route.ts`, `web/lib/games/legend.server.ts` | `10` B2, `09` N7 | Code |
| N3 | `GET /api/games/{ref}` adds `ratings`, `pairCapped`, `positionSlug` | `web/app/api/games/[ref]/route.ts`, `web/lib/play/game-extras.server.ts`, `CT/games.ts` | `03` §22.1 item 4 | Code |
| N4 | `GET /api/review/{ref}/complete` | `web/app/api/review/[ref]/complete/route.ts`, `CT/registry/review.ts` | `08` B1 | Code |
| N5 | `GET /api/coach/context?view=1` returns the start position without a ply | `CT/coach.ts`, `web/lib/coach/context.server.ts` | `08` B3 | Code |
| N6 | `GET /api/catalog/legends/{slug}`, `GET /api/catalog/lessons`, `GET /api/learn/lessons/{slug}`; `title` on `PositionCard`; `ref`, `line`, `legends`, `prose` on `OpeningDetail`; `from` in the lesson progress body | `web/app/api/catalog/**`, `web/app/api/learn/lessons/[slug]/**`, `CT/catalog.ts`, `CT/learn.ts` | `09` N1-N6 | Code |
| N7 | `GET /api/me/profile/overview` → `PlayerPublic`; 404 with reason `no_username` | `web/app/api/me/profile/overview/route.ts` | `11` B4 | Code |
| N8 | `GET /api/me/blocks` (20 or up to 50 rows, `meta.nextCursor`) | `web/app/api/me/blocks/route.ts` | `11` B5 | Code |
| N9 | Reports open to any signed-in user (mistake and puzzle stay member); new target `coach_answer` with reasons `offensive`, `wrong`, `other` | `CT/reports.ts`, `CT/registry/reports.ts`, `web/lib/reports/reports.server.ts` | `11` B6, `12` §8 item 1 | Contract |
| N10 | Contact form: a Bearer request skips BotID; limit per user | `web/app/api/contact/route.ts`, `web/lib/support/contact.server.ts` | `01` B1 | Code |
| N11 | Minimum version: header `x-rc-client`, 426 `client_upgrade_required` with `{minVersion, storeUrl}`, `clients` in `GET /api/system/notice` | `web/lib/api/client-version-gate.ts`, `web/lib/api/native-client.ts`, `web/lib/system/client-versions.ts` | `01` A1, R10 | Code |
| N12 | Viewer ref in private ETags (games list, one game, preferences, membership, export) | `web/lib/api/etag.ts` and the five routes | `01` B10 | Code |
| N13 | `POST /api/accounts/lichess/exchange` | new `web/app/api/accounts/lichess/exchange/route.ts`, `web/lib/accounts/lichess-oauth.ts`, `CT/accounts.ts` | `11` B1, R8 | Contract |
| N14 | Fallback page for the Lichess return, `noindex`, no logging of the query | new `web/app/native/lichess/page.tsx`, public path in `web/lib/auth/route-classes` | `11` B1b | Open |
| N15 | Push tokens: migration `20261225100000_native_push_tokens`; `POST` and `DELETE /api/me/push-devices`; env `NATIVE_APP_IDS` | `packages/db/prisma/schema.prisma`, `CT/notifications.ts`, `web/app/api/me/push-devices/route.ts`, `web/lib/notify/subscriptions.server.ts` | `10` B6, R9 | Code |
| N16 | APNs and FCM senders, chosen by `transport` | `WK/notify/{apns,fcm,sender,dispatcher}.ts`, `WK/config/env.ts`, `ops/env/manifest.ts` | `10` B8 | Code, being written |
| N17 | Association files and the scanner rule. The bare domain must serve them without a redirect, or be left out of the apps | `web/lib/auth/route-classes/index.ts:41`, new `p14.ts`, two new routes under `web/app/.well-known/` | `10` §11.2 | Open (only `web/lib/native/config.ts` reads the ids) |
| N18 | Store purchases: migration `20261225110000_store_purchases`; `POST /api/billing/iap/apple` and `/google`; webhooks `/api/webhook/app-store` and `/google-play`; `storeToken` in `GET /api/me` | `CT/iap.ts`, `web/lib/billing/stores/`, new routes, `web/lib/cron/tasks/membership-reconcile.ts` | `02` §9.3, R11 | Contract and migration; the store code is being written |
| N19 | `managedBy` (`web`, `app_store`, `google_play`, null) in the membership view and the deletion preview | `CT/billing.ts`, `CT/account.ts`, `CT/me.ts`, `web/lib/billing/membership-view.ts` | `02` §9.3 item 6 | Code, being written |
| N20 | Deletion: tell the member about a live store subscription; accept `appleAuthorizationCode` and revoke Apple's tokens | `web/lib/services/account-deletion.ts`, `web/app/api/me/route.ts` | `02` §10.3 | Contract |
| N21 | AI permission: `ai.permission` and `ai.version` in preferences; 403 reason `ai_permission_required` from the coach for app requests; the review-text job obeys it | `CT/preferences.plain.ts`, `web/lib/coach/ai-permission.server.ts`, `WK/jobs/review-text.ts` | `12` §8 item 2, R16 | Code |
| N22 | Public page for account deletion, linked in the Play listing | new `web/app/(marketing)/delete-account/page.tsx`, public path in `web/lib/auth/route-classes` | `12` §8 item 4 | Open |
| N23 | Privacy: name the AI provider, Apple and Google, and what the apps collect. Terms: store purchases and refunds; fill the placeholders | `web/content/legal/privacy.ts`, `web/content/legal/terms.ts` | `12` §8 items 3, 5 | Open |
| N24 | Compatibility test: no removed or renamed field, no new required request field, after the first release | new `CT/compat.test.ts` | `01` B13 | Open |
| N25 | Firewall rule so that Attack Challenge Mode does not block the apps | Vercel project `replay-chess`, `docs/runbooks/incident.md` | `01` B12 | Open |

### 4.2 Good to have

| # | Change | Files | Detail | State |
|---|---|---|---|---|
| N26 | `GET /api/accounts/{provider}/preview` | `web/app/api/accounts/[provider]/preview/route.ts` | `11` B3 | Code |
| N27 | `GET /api/train/prefs` | `web/app/api/train/prefs/route.ts` | `01` B7 | Code |
| N28 | `serverNow` in home, train today and bank; `noun` in weakness rows | `CT/home.ts`, `CT/train.ts`, `CT/weakness.ts` | `07` §18 | Code |
| N29 | `imageUrl` in the review's share info; `GET /api/share/{code}` for `/r/` links | `web/lib/services/analysis/share.ts`, `web/app/api/share/[code]/route.ts` | `08` B2, B7 | Code |
| N30 | `GET /api/help?platform=` | `web/app/api/help/route.ts`, `web/content/help-platform.ts` | `11` B14 | Code |
| N31 | `sound.haptics`; `"app"` as a consent source; sign-up sources `ios`, `android`; blocked words in names and bios; `catalogVersion` in `/api/me`; `accessCode` in the tournament `me` answer | `CT/preferences.plain.ts`, `CT/consent.ts`, `web/lib/auth/signup-source.ts`, `web/lib/profile/blocked-words.ts`, `CT/me.ts`, `CT/tournaments.ts` | `11` B10, B12, B13; `02` item 3; `01` B8; `10` B3 | Code |
| N32 | 402 for a paused member should point to `/settings/membership` | `web/lib/api/route.ts:218-220` | `02` §13 item 9 | Open |
| N33 | Friend-challenge pushes: do not hold "accepted" until 08:00; new kinds for "invited" and "arena game ready" | `packages/domain/src/notify/dispatch-rules.ts:41`, `web/app/api/challenges/route.ts` | `10` B7, B9 | Open; needs owner decision 11 |
| N34 | Join deadline for arena games | `WS/game/SessionRegistry.ts:171-182` | `10` B11 | Open |
| N35 | `GET /api/challenges/{code}/me` with `pairCapped` | new route, `web/lib/play/pair-cap.server.ts` | `10` B4 | Open |
| N36 | openapi.json: bearer scheme, idempotency header, second success codes, missing modules | `packages/contracts/scripts/openapi.ts` | `01` B9 | Open (426 and two modules added) |
| N37 | Malformed Bearer token answers 401, not a plain 500 | `web/middleware.ts:88` | `01` B11 | Open |
| N38 | Bot games: optional `clientEngine`; `bundled` as an engine source in analytics; native strength table | `CT/games.ts`, `packages/analytics/src/events/game.ts:39`, `web/scripts/calibrate-bots.ts` | `04` §13 | Open |

**Deploy order for push:** migration, then worker, then web. An old worker deletes native tokens as dead endpoints. Migrations are applied only with `prisma migrate deploy`.

**No change needed:** CORS, CSRF, cookies, `authorizedParties`, socket handshake, bot-game adjudication.

---

## 5. Open owner decisions

The answer I suggest is in the last column. Items 1 to 11 can stop a store release; the rest can wait until there is a build to look at, except items 14 and 18, which must be done before submission.

| # | Decision or task | Suggested |
|---|---|---|
| 1 | Apple Developer Program and Google Play Console accounts: personal or company. A new personal Play account needs 12 testers for 14 days first (`12` §0) | start now; company if one exists |
| 2 | Final bundle id and package name `tech.playchess.app`. They cannot change after the first upload | keep |
| 3 | Sell in the apps, store prices, lifetime as a one-time product, and the small-business fee programmes (`02` §14) | sell all three; iOS must sell to be allowed to unlock web memberships |
| 4 | The store's free trial follows the store account, not our one-trial ledger | accept the difference |
| 5 | What a non-member can do (`11` §15, R12) and whether bot games need the server (§6 item 1) | local, unsaved bot games in v1 |
| 6 | Browsing without an account: legends, openings, tournaments, shared links (`12` §6.4). Apple asks for it where no account is needed | allow it |
| 7 | Clerk production: Native API on, Apple sign-in on, both apps registered; plan level | needed before the first TestFlight build |
| 8 | Keys: APNs key, Firebase project, App Store server key, Play service account, Google OAuth clients | created by the owner, stored as env secrets |
| 9 | Turn on for everyone before the store build: `account-v3`, `import-v3`, `home`, `play-hub-v3`, `train`, `weakness`, `review-v3`, `coach`, `learn-v3`, `tournaments-v3`, `review-share`. With `account-v3` off, account deletion answers 404 | on |
| 10 | Legal text: placeholders in Terms and Privacy, name of the AI provider, store refunds, minimum age, EU trader status, support address, who answers reports and how fast | owner writes or approves |
| 11 | Push for "match found", "invited" and "arena game ready", and quiet hours for challenges | yes for invited; no for match found in v1 |
| 12 | Leaving the app during a live game: keep the limit of about 48 s and warn, or give phones more time (`03` §22.2) | keep and warn |
| 13 | Approve the remastered pieces, the app icon and the 3D art; rights to legend portraits and the names of living players. Already decided: repo pieces and badges, new sounds, the existing logo (R13, R17, R20, R21) | review in the design preview |
| 14 | Write down where the piece images and badge icons come from, in `apps/web/content/legal/licenses.ts`. It still says "source is not recorded" for the pieces, and Apple 5.2.1 asks for the rights to all content (`05` §16 items 1 and 3) | one line per file set, before submission |
| 15 | Lessons: approve the Opera Game text, and how many lessons at launch. `LEGEND_MIN_POSITIONS` = 8 in production may leave the catalogue empty | at least one lesson, and check the count |
| 16 | How long an old app version keeps working | 6 months; at once for security |
| 17 | Vercel's system-bypass beta, or never using Attack Challenge Mode on `/api/*` | ask for the beta |
| 18 | Domain `playchess.tech` expires on 2 Feb 2027 with auto-renew off | renew before the store submission |
| 19 | iOS builds in CI: a paid macOS runner, Xcode Cloud, or this Mac | this Mac for v1 |
| 20 | When to ask for push permission; haptics; auto-advance after a solved puzzle; a confirm on End Session; "FSRS" in player text; milestone text; Lichess credit; bot names | see the owner sections of `07` §19, `09` §11, `11` §15 |
| 21 | An inbox for notifications in the app (`10` B10) | later |

---

## 6. Not settled

1. **R12 and the backend disagree.** R12 gives a signed-in non-member bot games and a "Not Now" on the plan step. The server answers 402 to `POST /api/games`, `/api/play/hub` and `/api/home` for them, and refuses to finish onboarding. My proposal needs no server change: bot games of a non-member run on the phone, are not saved and get no review; "Not Now" is a flag on the device per user, so after a reinstall the plan step shows again; Home and the other member tabs show the paywall card. The other way is to open `POST /api/games` for `BOT` and `complete:true` to every signed-in user, which also creates games and analysis work without a membership. The architect or the owner must choose.
2. **Two URL schemes.** R2 says `replaychess`; the server's Lichess list has `tech.playchess.app:/lichess`. Register both in both apps, or change the list before it ships.
3. **The bare domain in R2.** `playchess.tech` cannot verify app links while it redirects. Either it serves the two files itself or the apps list only `www`.
4. **Bearer auth has not been proven live.** One signed-in request with only `Authorization`, to a JSON route, to the coach stream and to `GET /api/socket-token`, should be the first thing the app builders do.
5. **Web members and AI consent.** By default only app requests need the consent (`COACH_AI_PERMISSION=native`). A web member's review text is written without a question, and the app then shows it. `12` §8 item 2 would ask everyone.
6. **Selling rules** in `02` §9.1 and `12` §6 are readings of the store guidelines, not answers from Apple or Google.

---

## 7. Corrections made in the specs

| Subject | Was | Now | Files |
|---|---|---|---|
| Production host | bare domain | `www` | 02, 09, 10, 11 |
| Lichess | start and finish pair; redirect `/app/lichess` | exchange route; `www…/native/lichess` | 01, 02, 11 |
| Push | three different designs | `/api/me/push-devices` | 01, 02, 03, 07, 08, 10, 11, 12 |
| Minimum version | `x-rc-build`; `/api/me`; own config route | `x-rc-client`, 426, system notice | 02, 07, 11, 12 |
| Tabs and bar height | six tabs; 64 on Android | five tabs; 56 | 05, 06, 10, 11 |
| Game-over button | "Analyse Game" | the `review-v3` buttons | 03, 06 |
| Premove colour | `.28` | `.38`; `.28` is a move held while reconnecting | 03 |
| Player bar | avatar 28, clock 17 | avatar 32, clock 20 (17 on short stages) | 03 |
| Live control bar | Draw, Flip, … | Back, Next, Offer Draw, More | 05 |
| Pieces, badges, sounds | three different answers | repo pieces from the remastered files, repo badge SVGs, new sounds | 03, 04, 05, 08, 09, 12 |
| Engine | three Stockfish options | Chal fork | 12 |
| Best-move text | "needs an engine library" | the rules port is enough | 08 |
| Share and shared-position auth | member | owner, any signed-in user | 08 |
| Coach reports and AI permission | missing | `coach_answer`, 403 `ai_permission_required` | 08, 11 |
| "New tournaments" switch | listed | does not exist on the web | 10 |
| `not_bankable`, haptics key, train dot, offline chip | missing | added | 01, 11, 05 |
| Who bills a membership | `origin` | `managedBy` | 11 |
