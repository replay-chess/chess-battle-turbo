# Screenshots: shot list for both stores

Checked on 25 December 2026. Sizes: developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/ and support.google.com/googleplay/android-developer/answer/9866151.

For the agent who makes them: take every picture from fixture mode, never from a real account. Save raw pictures to `~/.config/replay-chess/build/native/shots/store/<ios|android>/<device>/<number>-<name>-raw.png` and finished ones beside them without `-raw`.

## 1. Sizes to deliver

| Set | Pixels | Device to use | Number | Format |
|---|---|---|---|---|
| iPhone, large | 1320 × 2868 | simulator iPhone 17 Pro Max or 18 Pro Max | 8 | PNG or JPEG, no alpha channel |
| iPhone, medium. **This is the size Apple requires** | 1206 × 2622 | iPhone 17 Pro or 18 Pro | 8 | same |
| iPad 13" | 2064 × 2752 | iPad Pro 13-inch (M5) | 7 | same |
| Android phone | 1080 × 1920 (9:16) | emulator, `wm size 1080x1920`, `wm density 420` | 8 | 24-bit PNG or JPEG, no alpha, up to 8 MB |
| Android 7" tablet | 1080 × 1920 (9:16) | `wm size 1080x1920`, `wm density 288` (600 dp wide) | 7 | same |
| Android 10" tablet | 2560 × 1440 (16:9), landscape | `wm size 2560x1440`, `wm density 320` | 7 | same |

- The task said iPhone 6.9". Apple's page today reads: "iPhone: At least one screenshot for iPhone with Dynamic Island (medium display)" and "iPad (if your app supports iPadOS): At least one screenshot for iPad 13-inch display". Deliver both iPhone sizes, so nothing is scaled up.
- iPhone Duo (folding): not needed yet. "Starting in April 2027, screenshots will be required for any app using the iOS 27.1 SDK or later." We build with that SDK, so plan 1398 × 2034 and 2007 × 2853 for the first update in spring.
- Google accepts 2 to 8 phone pictures and wants at least 4 for tablets. A foldable set (3 to 8) is optional: not for version 1. A game needs at least three at 1080 × 1920 or 1920 × 1080 to be recommended.
- Put the emulator back afterwards: `wm size reset`, `wm density reset`.

## 2. Rules for every picture

1. Real app screens only. Apple 2.3.3: "Screenshots should show the app in use, and not merely the title art, login page, or splash screen."
2. No price, no "free", "best", "new" or "sale", no "Download now". No emoji, no exclamation mark.
3. Only invented people. Apple 2.3.9: "display fictional account information instead of data from a real person". The member is `knightowl_88`. Opponents also need invented names. Search each picture for a real player's name before it is used.
4. No other brand: no Chess.com or Lichess name, logo or colour, no "Imported from" row. The fixture member has a linked Chess.com account, so keep away from Settings → Connected accounts and from source tags in lists.
5. No device frame in the Google pictures (the page lists "Device imagery" among the things to avoid), no Android sign in the Apple pictures and no Apple sign in the Google ones.
6. Status bar: 9:41, full battery, full signal, no notification icons. iOS: `apps/ios/scripts/screenshot.sh` already does it. Android: demo mode (`adb shell settings put global sysui_demo_allowed 1`, then the `com.android.systemui.demo` broadcasts), clock 10:00.
7. Light appearance for pictures 1, 2, 4, 5 and 7; dark for 3, 6 and 8. That shows both, and the row keeps a rhythm.
8. Default board colour `graphite`, default pieces. No hover, focus ring, loading bar, toast or keyboard, except where the list asks for it.
9. A picture is wrong if a number on it contradicts another picture: rating, name, date and the count of due mistakes must be the same everywhere.

## 3. Layout of a finished picture

**Android tablets: no caption, no frame, only the app's screen, edge to edge.** Google on large screens: "Exclude additional text that is not part of your core app experience". So the 7" and 10" pictures are the raw pictures. Everything below is for iPhone, iPad and the Android phone.

- Background: the page colour of the app for that appearance (tokens in `05-design-system.md`), flat.
- Caption at the top, Geist SemiBold, in Title Case, one or two lines, at most five words a line, at least 72 px high letters on the 1320 px picture.
- Under it, only where the table says "member", a small line in the secondary text colour: `Needs the Coaching membership`. Reason: Apple 2.3.2 asks that screenshots "clearly indicate whether any featured items, levels, subscriptions, etc. require additional purchases". Google asks the same of listings.
- Then the screen itself with rounded corners, cut by the lower edge, at 84 % of the width.
- At least 40 px of space between caption and screen. The board must be complete, never cut.

## 4. Shots, in order

People see the first three without scrolling, so these say what makes ReplayChess different: a review, the turning point, the coach. Playing chess comes seventh, because every chess app can do that.

| No. | Screen (id) and route | State the fixture must hold | Caption | Why here | Sets |
|---|---|---|---|---|---|
| 1 | Review summary (RV2), `/review/{ref}` | a game `knightowl_88` lost by one mistake in move 24. Result line, accuracy of both sides, the graph with one clear drop, three key moments listed | **Learn From Your Own Games** | the promise in one picture | all. Member |
| 2 | Key moment (RV3), `/review/{ref}` with the first moment open | the board at the turning point, the played move with its badge, the better move as an arrow, two lines of plain text | **See the Moment It Turned** | shows how short a review is | all. Member |
| 3 | Coach (RV9), `/review/{ref}/coach` | one question ("Why was the rook move wrong?") and one full answer of 40 to 60 words with a move chip. Consent already given. The answer must be right for the position | **Ask the Coach Why** | the strongest difference | all. Member |
| 4 | Mistake Bank (TR2), `/train/bank` | four due today, twelve in all, three groups with small boards | **Turn Mistakes Into Puzzles** | the habit | all. Member |
| 5 | Weakness Profile (TR7), `/train/weakness` | five patterns, the first one clearly the largest ("Loose pieces"), a trend, a Practise button | **Find the Pattern** | what keeps people for months | all. Member |
| 6 | Home (HM1), `/home` | today's plan with three items, one done; badge 4 on Train | **A Short Plan for Today** | shows that ten minutes are enough | all. Member |
| 7 | Live game (PL9), `/game/{ref}` | middle game, both clocks running, opponent with an invented name, last move marked, no dialog | **Play Bots, Friends or Arenas** | reassures: you can also play here | all. Bots are free, the rest needs Coaching: line `Bot games are free. Online games need Coaching` |
| 8 | Opening page (LN9), `/openings/{slug}`, e.g. the Italian Game | board after the main moves, name, first replies, moves list | **Look Up Any Opening** | works without an account | iPhone and Android phone. No small line |

For iPad and both tablets leave out number 8. If the state of a row cannot be reached, replace it with `/legends/positions` (caption "Play Famous Positions"), checked for names of living players.

**iPad and 10" tablet** use the wide layouts: number 1, 2, 3 and 7 must show board and side panel next to each other. If a screen shows the phone layout in the middle of an empty page, the screen is not ready for the store, and the finding goes back to its builder. iPad: portrait for 1 to 7, because the required size 2064 × 2752 is portrait. If landscape looks clearly better, 2752 × 2064 is also accepted, but then for all seven.

## 5. How to take them

iOS:

```bash
cd /Users/rohitpandit/open_source/cbt-wt/native/apps/ios
scripts/screenshot.sh --route /train/bank --fixtures member --out ~/.config/replay-chess/build/native/shots/store/ios/iphone-large/4-bank-raw.png
```

Add `--dark` for 3, 6 and 8. Choose the device with `RC_UDID=<simulator id>` in front of the command.

Android:

```bash
adb shell am start -S -n tech.playchess.app/tech.playchess.replaychess.MainActivity --es rc_fixtures member --es rc_route /train/bank
adb exec-out screencap -p > ~/.config/replay-chess/build/native/shots/store/android/phone/4-bank-raw.png
```

Both extras are read by `apps/android/app/src/debug/kotlin/tech/playchess/replaychess/launch/DebugLaunchHook.kt`, only in the debug build.

**What was missing on 25 December, 00:30.** The code knows the viewers `member`, `nonmember`, `onboarding` and `signedout` (`apps/ios/Packages/ReplayKit/Sources/RCData/Debug/Fixtures.swift`), but the folder with the answers, `packages/native-fixtures`, did not exist. Whoever fills it needs these fixtures for the store: one game and its review (1, 2, 3 use the same one), a coach thread, a bank of twelve, a weakness report, a day plan, a live game, one opening.

## 6. Alt text

Google allows 140 characters for each picture (answer 9866151). On iOS there is no such field.

| No. | Alt text |
|---|---|
| 1 | `Review of a lost game with the accuracy of both players, a graph with one clear drop and a list of three key moments.` (117 of 140) |
| 2 | `Chessboard at the turning point of a game. The played move has a badge and an arrow shows the better move.` (106 of 140) |
| 3 | `Conversation with the coach. The player asks why a rook move was wrong and gets a short answer in plain words.` (110 of 140) |
| 4 | `Mistake Bank with four puzzles due today, each with a small board from the player's own games.` (94 of 140) |
| 5 | `Weakness Profile with five patterns. Loose pieces is the largest, with a button to practise it.` (95 of 140) |
| 6 | `Home page with the plan for today: a game to review, four due mistakes and a set of puzzles.` (92 of 140) |
| 7 | `Live chess game in the middle game with both clocks and the names of the two players.` (85 of 140) |
| 8 | `Page about the Italian Game with a board, the main moves and the most common replies.` (85 of 140) |
| Feature graphic | `A chessboard in ivory and dark tones with a few large pieces, and the name ReplayChess.` (87 of 140) |

If the final picture differs, change the text. It must describe what is there.

## 7. Icon and feature graphic

| File | Specification | Content |
|---|---|---|
| App Store icon | 1024 × 1024 PNG without alpha, comes from the asset catalogue of the build, not uploaded | remastered logo (R21). Also check the dark and tinted versions |
| Play icon | 512 × 512, 32-bit PNG with alpha, up to 1 MB | same art on a full square. Google rounds the corners |
| Play feature graphic | 1024 × 500, JPEG or 24-bit PNG, no alpha. Without it the listing cannot be published | a 3D scene in the "bold" style (R27). Focal point in the middle, no small text, no price, no badge of a store. Google advises against "pure white, black, or dark gray" because they disappear into the shop's page. The bold style is near-black, so give this one a warm ivory or brass ground |

## 8. Last check

- [ ] Exact pixel size: `sips -g pixelWidth -g pixelHeight -g hasAlpha <file>`; alpha must be `no` (icon for Play excepted).
- [ ] 8 + 8 + 7 pictures for Apple, 8 + 7 + 7 for Google, plus icon and feature graphic.
- [ ] Read every word on every picture once more: spelling, British English, no placeholder.
- [ ] The coach's answer in picture 3 has been checked with an engine.
- [ ] No name, logo or colour of another chess site, no real person.
- [ ] Each screen looks the same in the build that is submitted. Take the pictures again if it changed.
