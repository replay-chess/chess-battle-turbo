# 05 · Design system for the iOS (SwiftUI) and Android (Compose) apps

Source of truth: the shipped web code on branch `native-apps`. Paths: `W/` = `apps/web/`, `P/` = `packages/`. Design boards (`V3iPhone*`, `V3Android*`, `V4iPhone*`, `V4Android*`, and the DS README) live outside the repo in the owner's design-ref folder; where a board and the code differ, the code wins and the difference is noted.
`W/design.md` is an old marketing prompt (dark gradients, "Chess Battle", "win money"). **It is superseded. Do not use it.**

Marks used below: **[CODE]** what the web does. **[NATIVE]** a rule set by this spec because a phone app needs one. **[OWNER]** needs the owner.

---

## 1. Principles

1. The interface is quiet so the board can be loud. Warm paper page (light) or pure black (dark), one accent, hairlines, a serif for display, a sans for the rest.
2. **Borders, not shadows.** The board is the one object with depth.
3. **Square.** Corner radius 0 on buttons, cards, sheets, dialogs, inputs, chips, toasts, banners, the board. Round only: dots, avatars, move badges, count badges, switch track/thumb, radio ring, spinner, sheet grabber.
4. **One accent.** Dark brown in light, white in dark. It fills the primary button and selected/on states. No second brand colour.
5. One primary action per view, at most one text link beside it.
6. **One viewport for board screens.** Board, both player bars, both clocks and the controls are all visible without scrolling. Only lists scroll, inside their own region.
7. A control bar **or** the tab bar, never both. Game, review, trainer, coach, lesson and onboarding hide the tab bar.
8. Decisions (draw offer, rematch) live in an action bar, never in a toast.
9. Skeletons for loading a screen; spinners only inside a button or beside a line of text.
10. Status is never colour alone: always symbol or word too.
11. Explanations live behind an info button (ⓘ), not as paragraphs under titles.

**Forbidden:** gradients as decoration, gradient text, glass/blur cards, drop shadows on cards or buttons, rounded cards, coloured buttons other than accent and danger, emoji, bold serif, eyebrow-plus-divider stacks on app screens (the 0.4em eyebrow is marketing only), exclamation marks (one exception in the DS, "You Won!", which the current result card no longer uses), page scrolling on a board screen, Unicode chess pieces, mixing piece sets, tinting the default board with a brand colour, celebratory confetti, showing move grades during a live game.

---

## 2. Colour tokens

Values from `W/app/globals.css:270-400` (light) and `:402-495` (dark), re-read for this spec. oklch and color-mix values were converted to sRGB with a script; five vivid ones are clipped to the sRGB gamut, which is what to ship. `#RRGGBB @ .62` means that colour at 62 % alpha.

### 2.1 Surfaces, text, lines, accent

| Native name | Web token | Light | Dark |
|---|---|---|---|
| `bg` | cb-bg | `#FAF9F6` | `#000000` |
| `surface` | cb-surface | `#FFFFFF` | `#0A0A0A` |
| `surfaceElevated` | cb-surface-elevated | `#F5F3F0` | `#FFFFFF @ .03` |
| `fill` | cb-fill (pressed, skeleton, info bars) | `#F5F3F0` | `#161616` |
| `hover` | cb-hover | `#000000 @ .04` | `#FFFFFF @ .05` |
| `text` | cb-text | `#1A1A1A` | `#FFFFFF` |
| `textSoft` | cb-text-soft: **the default secondary text** | `#000000 @ .62` (on bg = `#5F5F5D`) | `#FFFFFF @ .62` (= `#9E9E9E`) |
| `textSecondary` | cb-text-secondary | `#000000 @ .55` | `#FFFFFF @ .5` |
| `textMuted` | cb-text-muted: decoration only | `#000000 @ .35` | `#FFFFFF @ .3` |
| `textDisabled` | cb-text-disabled | `#000000 @ .4` | `#FFFFFF @ .35` |
| `textFaint` | cb-text-faint: decoration only | `#000000 @ .15` | `#FFFFFF @ .1` |
| `border` | cb-border | `#000000 @ .08` | `#FFFFFF @ .1` |
| `borderSubtle` | cb-border-subtle | `#000000 @ .06` | `#FFFFFF @ .07` |
| `borderStrong` | cb-border-strong (secondary buttons, chips, sheets) | `#000000 @ .15` | `#FFFFFF @ .2` |
| `borderInput` | cb-border-input (3:1) | `#000000 @ .45` | `#FFFFFF @ .4` |
| `borderDashed` | cb-border-dashed | `#000000 @ .22` | `#FFFFFF @ .22` |
| `accent` | cb-accent | `#3D3229` | `#FFFFFF` |
| `onAccent` | cb-accent-fg | `#FFFFFF` | `#000000` |
| `accentPressed` | cb-accent-hover | `#1A1A1A` | `#D4D4D4` |
| `accentDisabled` | accent at 35 % | `#3D3229 @ .35` | `#FFFFFF @ .35` |
| `backdrop` | cb-backdrop (bars over scrolling content) | `#FAF9F6 @ .85` | `#000000 @ .85` |
| `scrim` | cb-scrim (sheets) | `#1A1A1A @ .32` | `#000000 @ .6` |
| `scrimModal` | cb-scrim-modal (dialogs) | `#1A1A1A @ .4` | `#000000 @ .7` |
| `skeletonShine` | cb-skeleton-shine | `#FFFFFF @ .7` | `#FFFFFF @ .06` |
| `switchOffBorder` | `W/components/ui/switch.tsx` | `#000000 @ .25` | `#FFFFFF @ .3` |
| `focusRing` | cb-text, 2 wide, offset 2 | `#1A1A1A` | `#FFFFFF` |

Increased contrast (iOS "Increase Contrast", Android high-contrast setting): `border` becomes `#000000 @ .3` / `#FFFFFF @ .35` (`globals.css:628-631`). **[NATIVE]** also map `textSoft` to `text`.

### 2.2 Status

| Name | Light | Dark | Tinted background light / dark |
|---|---|---|---|
| `good` | `#4F6B3A` | `#8FAE74` | `#F3F6EF` / `#1A1E17` |
| `warn` | `#8A5A12` | `#D39B45` | `#FBF6EC` / `#221B11` |
| `bad` | `#A3412E` | `#E07B63` | `#FBF1EE` / `#241815` |
| `danger` (button fill, white text) | `#A3412E`, pressed `#7F3123` | same | none |

Tone borders = the tone at 45 % alpha (`73` hex). Dashed "Game starts here" divider and tournament pills use 50 %. Review notes: bad fill 6 % with 30 % border, good fill 7 % with 30 % border (`W/features/review/review.css:93-98`).

**[NATIVE] `onStatus` = `#FFFFFF` in light, `#000000` in dark.** The web paints the low-time clock white on `warn`/`bad` in both themes (`W/features/game/screen/game.css`, `.g-clk[data-running][data-tone]`). In dark that is only 2.46:1 on `#D39B45` and 2.92:1 on `#E07B63`; black gives 8.54 and 7.18.

### 2.3 Meaning colours

| Token | Light | Dark | Used for |
|---|---|---|---|
| emerald400 / 500 | `#059669` / `#047857` | `#34D399` / `#10B981` | narration "current word", now playing |
| green400 / 500 | `#16A34A` / `#15803D` | `#4ADE80` / `#22C55E` | rare |
| blue400 / 500 | `#2563EB` / `#1D4ED8` | `#60A5FA` / `#3B82F6` | info links |
| sky300 / 400 / 500 | `#0369A1` / `#0284C7` / `#0369A1` | `#7DD3FC` / `#38BDF8` / `#0EA5E9` | the legend's moves |
| amber200 / 400 / 500 | `#B45309` / `#D97706` / `#B45309` | `#FDE68A` / `#FBBF24` / `#F59E0B` | stars, victory |
| resultVictory / Defeat / Draw plate | `#B4821E @ .2` / `#3D3229 @ .12` / `#3D3229 @ .1` | `#B4821E @ .35` / `#282828 @ .45` / `#646464 @ .35` | legacy result plates; the current result card does not use them |

The `cb-defeat-*`, `cb-draw-gradient-*`, `cb-overlay-scrim`, `cb-grid-line`, `sidebar-*` and `chart-*` tokens are legacy or desktop/admin only. Do not port them. The shadcn aliases resolve to: primary `#171717`/`#E5E5E5`, destructive `#E7000B`/`#FF6467`; only third-party auth widgets use them.

### 2.4 Contrast (computed)

| Text on `bg` | Light | Dark | Verdict |
|---|---|---|---|
| text | 16.5 | 21.0 | pass |
| textSoft | 6.1 | 7.85 | pass: use for all readable secondary copy |
| textSecondary | 4.7 | 5.28 | passes narrowly |
| textMuted / textDisabled | 2.43 / 2.83 | 2.46 / 3.01 | **fails**: decoration or truly disabled only |
| borderInput | 3.32 | 3.66 | pass for controls |
| borderStrong | 1.41 | 1.66 | fails 3:1: never the only sign that something is a control |
| good / warn / bad | 5.70 / 5.62 / 5.95 | 8.47 / 8.54 / 7.18 | pass |
| onAccent on accent | 12.45 | 21.0 | pass |

---

## 3. Typography

### 3.1 Families and files

| Role | Family | Licence | Files to bundle | Fallback |
|---|---|---|---|---|
| sans | **Geist** | SIL OFL 1.1 | `Geist[wght].ttf` (variable 100-900) from `github.com/vercel/geist-font` | system |
| mono | **Geist Mono** | SIL OFL 1.1 | `GeistMono[wght].ttf`, same repository | SF Mono / Roboto Mono |
| serif | **Instrument Serif** | SIL OFL 1.1 | `InstrumentSerif-Regular.ttf`, `InstrumentSerif-Italic.ttf` from `github.com/Instrument/instrument-serif` or Google Fonts | Georgia / Noto Serif |

- The web loads them through `next/font/google` (`W/app/layout.tsx`). The files in the repo are web formats only (`W/app/fonts/Geist*VF.woff`, `W/public/fonts/share/*.woff2`, latin subset): fetch the TTFs from the sources above and keep each `OFL.txt` in the app's licences screen.
- If the variable font misbehaves on an old Android version, bundle static 400, 500, 600 (sans) and 400, 500, 700 (mono).
- Serif is 400 only. **Never bold it.** All digits that change or align use tabular figures (`.monospacedDigit()` / `fontFeatureSettings = "tnum"`).
- Geist covers Latin and Cyrillic; other scripts in player names fall back to the system font. That is fine.

### 3.2 Scale (pt/sp at the default text size)

Line height is a multiple; tracking is in em, with the pt value at that size.

| Style | Font | Size / line | Weight | Tracking | Where |
|---|---|---|---|---|---|
| `title` | serif | clamp(28, 4.9 % of screen height, 44) / 1.05 | 400 | -.01em | page titles (41.7 on an 852 pt screen, 32.7 on 667) |
| `heading` | serif | clamp(28, 3.6 % of screen height, 32) / 1.1 | 400 | -.01em | dialog and sheet titles |
| `onbTitle` | serif | 32 / 1.05 | 400 | -.01em | onboarding step titles on phones |
| `result` | serif | 28 / 1.08 (36 when the panel has room; 22 in the arena card) | 400 | -.01em | game result |
| `sectionSerif` | serif | 26 / 1.15 | 400 | -.01em | hub section heads, coach and review heads |
| `cardSerif` | serif | 24 / 1.1 | 400 | -.01em | card empty states, coach intro |
| `emptyPage` | serif | 36 / 1.05 | 400 | -.01em | page empty states |
| `paywallHead` | serif | 22 / 1.15 | 400 | 0 | renew sheet heading |
| `price` | serif | 40 / 1.0 | 400 | 0 | plan price (36 in the plan summary) |
| `statNumber` | mono | 32 / 1.0 | 400 | 0 | session summary tiles |
| `wordmark` | serif | 20 / 28 | 400 | -.025em (-0.5) | "ReplayChess" in the top bar |
| `bodyLarge` | sans | 17 / 1.45 | 400 | 0 | summary lead |
| `input` | sans | 16 / 1.5 | 400 | 0 | text fields |
| `body` | sans | 15 / 1.5 | 400 | 0 | body, coach text on phones |
| `button` | sans | 14 / 1.4 (15 in auth forms) | 500 primary, 400 secondary | 0 | buttons, chips, names |
| `ui` | sans | 13 / 1.4 | 400 or 500 | 0 | tabs, hints, banner text, row subtitles |
| `caption` | sans | 12 / 1.4 | 400 | 0 | hints, control-bar labels |
| `tabLabel` | sans | 11 / 1.3 | 400, current 600 | 0 | tab bar |
| `overline` | mono | 11 / 1.3 | 500 | .12em (1.32), UPPERCASE | section labels, `textSoft` |
| `tag` | mono | 10 / 1.4 (md 11) | 500 | .12em, UPPERCASE | tags, pills |
| `clock` | mono | 20 / 1.3 (17 when the stage is 620 pt tall or less) | 500 | 0 | clocks |
| `move` | mono | 14 / 32 rows (13 in the review strip) | 400 | 0 | SAN |
| `rating` | mono | 12 / 1.4 | 400 | 0 | ratings, scores, timings |

Sources: `globals.css:229-241`, `W/components/onboarding/onboarding.css`, `W/components/train/hub/parts.tsx:31`, `W/features/game/screen/game.css`, `W/features/coach/coach.css`, `W/components/billing/RenewSheet.tsx`.

Uppercase is applied by the style, never typed into strings (VoiceOver would spell capitals out).

### 3.3 Dynamic Type / font scale **[NATIVE]**

- Every style scales with the OS setting. iOS: `Font.custom(_, size:, relativeTo:)` with title styles → `.largeTitle`/`.title2`, body → `.body`, ui → `.footnote`, overline/tag/tabLabel → `.caption2`. Android: `sp` everywhere.
- Lists, settings, coach text, review notes, paywall, onboarding, lessons: no cap; content scrolls.
- Fixed chrome is capped so a one-viewport board screen survives: tab bar and control-bar labels, player bars, clocks, tags and segmented controls stop at 1.3x (iOS `.dynamicTypeSize(...DynamicTypeSize.xxxLarge)`). Above that, iOS shows the large-content viewer for tab and control icons.
- On a board screen at accessibility sizes: the move strip collapses to one row first, then the status line; board, clocks and controls never leave the screen. The board keeps a minimum of 220 pt.

---

## 4. Spacing, shape, lines, elevation, layers

- **Spacing steps:** 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80. Screen side margin on phones **16**. Card padding 14 (compact), 16-18 (default), 20 (hero). Gap between cards 12. Icon to label 8.
- **Radii:** 0 by default; 4 for move cells only; full circle for the round items in §1.3.
- **Lines:** 1 pt/dp hairline (not 1 physical pixel: at 8 % alpha a 0.33 pt line disappears). Accent rules: 2. Selected radio card: accent border plus inset 1 (reads as 2). Plan card: accent border with a 2 top edge.
- **Elevation.** y / blur / alpha of black, light · dark:

| Token | Value | Use |
|---|---|---|
| `shadowBoard` | 1 / 3 / .04 · .2 | the board |
| `shadowToast` | 4 / 14 / .08 · .5 | toasts |
| `shadowPop` | 6 / 20 / .10 · .6 | menus, popovers, "New answer" chip |
| `shadowDialog` | 12 / 40 / .16 · .7 | dialogs |
| `shadowModal` | 20 / 60 / .18 · .7 | large modals |
| promotion picker | 6 / 20 / .25 both | picker column |

CSS blur B is about iOS `shadow(radius: B/2)`. On Android use a drawn blur shadow (`Modifier.dropShadow` or a cached bitmap), not `elevation`, whose colour and offset differ by API level.

- **Layers:** nav 10 < popover 40 < dialog/sheet 50 < toast 60.

---

## 5. Motion

Standard curve `ease-rc` = cubic-bezier(.2, .8, .2, 1) (`globals.css:243`). iOS `.timingCurve(0.2, 0.8, 0.2, 1, duration:)`; Compose `CubicBezierEasing(.2f, .8f, .2f, 1f)`.

| Id | What | Timing |
|---|---|---|
| press / colour change | background, text, border | 150 ms |
| `fade` | opacity 0→1 with 4 up | 200 ms ease-rc |
| `pop` | opacity, scale .98→1 (menus, dialogs) | 200 ms ease-rc |
| `inTop` / `inBottom` | from -6 / from +8, with opacity (toasts, bars) | 200 ms ease-rc |
| `sheet` | translateY 100 %→0 | 240 ms ease-rc |
| `spin` | spinner | .8 s linear loop |
| `shimmer` | shine sweep -100 %→100 % | 1.6 s ease-in-out loop |
| `pulse` | opacity 1↔.25 (live dot, thinking dot) | 1.2 s ease-in-out loop |
| `glow` | ring 0→6, accent 18 % (matchmaking) | 1.6 s ease-in-out loop |
| `hairline` | top route-progress line, 2 thick accent, width 0→82 % by 70 % → 100 % | 2.6 s, shown only after 200 ms |
| progress bar | width | 200 ms linear |
| switch thumb | x 3→21 | 150 ms ease-rc |
| disclosure chevron | rotate 180° | 150 ms |
| countdown "last 5" | scale 1→1.08→1 each second, `bad` colour | 1 s ease-in-out |
| countdown ring | sweep | 200 ms linear steps |
| clock colours | background and text | 200 ms |
| eval bar | width/height | 250 ms ease-out |
| coach sentences | opacity, 3 up | 120 ms ease-out |
| stars (lesson) | each star pops in | 200 ms stagger |
| toast timer bar | scaleX 1→0 | linear over the toast's life |
| **board:** slide | piece from→to | 180 ms ease-out (setting Fast 90, Off 0; 120 in review) |
| capture | captured piece fades | 120 ms ease-out |
| check glow | opacity .4→1→.85 | 300 ms ease-out |
| promotion picker | opacity, scale .96→1 | 140 ms ease-rc |
| illegal move | shake x ±4 at 0/20/40/60/80 % | 180 ms × 2 |
| drag lift | scale 1.06 | 120 ms ease-out |

Native navigation pushes use the platform's own transition. No springs, no bounce, no parallax, no confetti.

**Reduced motion** (OS setting, or app setting Motion = Reduce): all of the above become instant or a plain 150 ms opacity fade; board moves jump; the shake becomes a 360 ms inset 3 px `bad` outline; shimmer is a flat fill; spinner is a static ring next to its text; toast timer bar hidden; rings show digits only. App setting values: `system | reduce | full` (`P/contracts/src/http/preferences.plain.ts`).

---

## 6. Haptics **[NATIVE]** (the web has none)

iOS generators; Android `View.performHapticFeedback` constants (no permission needed), with the fallback for older API levels. All of it obeys the OS haptics setting and one app switch.

| Moment | iOS | Android |
|---|---|---|
| Pick up a piece / select | `.selection` | `CLOCK_TICK` |
| Own move lands | impact `.light` | `VIRTUAL_KEY` |
| Capture | impact `.medium` | `CONTEXT_CLICK` |
| Check (either side) | impact `.rigid` | `KEYBOARD_TAP` ×2, 60 ms apart |
| Illegal move | notification `.error` | `REJECT` (30+), else `LONG_PRESS` |
| Premove set / cancelled | `.selection` | `CLOCK_TICK` |
| Opponent's move | none | none |
| Low time: crossing 10 s, once | notification `.warning` | `LONG_PRESS` |
| Game over: win / draw / loss | `.success` / impact `.medium` / impact `.soft` | `CONFIRM` / `CONTEXT_CLICK` / `CONTEXT_CLICK` |
| Puzzle or bank card correct / wrong | `.success` / `.error` | `CONFIRM` / `REJECT` |
| Match found, draw or rematch offer arrives | notification `.warning` | `LONG_PRESS` |
| Sheet detent, slider step, eval-graph scrub, segmented change | `.selection` | `SEGMENT_TICK` (34+), else `CLOCK_TICK` |
| Long-press arrow starts | impact `.light` | `LONG_PRESS` |
| Achievement | `.success` | `CONFIRM` |

Never a haptic every second of the low-time tick. Never a haptic in a spectated game.

---

## 7. Icons

### 7.1 Rules

- One set on both platforms: **Lucide** (ISC licence). Outline, round caps, `currentColor`, no filled or duotone UI icons. Import the SVGs as template images (iOS asset catalogue, "Preserve Vector Data") and `VectorDrawable`s. Do not use SF Symbols in the shared design: their licence is Apple-platform only and the two apps would drift. Exceptions on iOS: the system share glyph and system back gesture chevrons are acceptable.
- Sizes and strokes: tab bar and rows 20 at 1.75; control bar 18 at 2; controls 16 at 2; inside tags 10-14 at 2.5-3; empty states 18-20 at 1.5.
- The game screen has its own 17 hand-drawn 24-grid paths at stroke 2: `W/features/game/screen/icons.tsx` (Prev, Next, Draw = two lines, Hint = bulb, Undo, X, Flip, Lock, More, Share, Flag, Sound, Reload, Link, Download, List, Arrow). Copy those path strings, or use the Lucide equivalents in the table.
- The renew sheet has two more: engine line (bars) and later (clock) (`W/components/billing/RenewSheet.tsx`, `EngineLineIcon`, `LaterIcon`).

### 7.2 Which icon means what

| Area | Icons (Lucide name = meaning) |
|---|---|
| Tab bar (`W/lib/nav/destinations.ts:124-282`) | `House` Home · `Play` Play · `Crosshair` Train · `BookOpen` Learn · `RotateCcw` Review · `UserRound` Profile · `Settings` Settings (not in the bar) |
| Settings list | `Grid3x3` Board · `Crown` Pieces · `Volume2` Sounds · `Sun` Appearance · `Bell` Notifications · `Target` Training · `UserRound` Account · `CreditCard`/`WalletCards` Membership · `Link2` Connected Accounts |
| Train | `Landmark` Mistake Bank · `Puzzle` puzzles · `Target` weakness drills · `BookOpen` lesson/review step · `ListTree` opening lines · `Flame` streak · `Check` done · `Lightbulb` hint · `Eye` show solution · `Shapes` themes · `SlidersHorizontal` filter · `Trash2` remove |
| Game | `ChevronLeft`/`ChevronRight` previous/next · `Equal` offer draw · `Lightbulb` hint · `Undo2` take back · `ArrowUpDown` flip · `Lock` moves locked · `MoreHorizontal` more · `Flag` resign · `Volume2`/`VolumeX` sound · `RotateCw` rematch/reload · `Share2` share · `Link2` copy link · `Download` PGN · `List` move list |
| Review | `Share` · `GitCompareArrows` compare · `Crosshair` add to bank/train · `RefreshCcw` retry · `CloudOff` offline copy |
| Coach | `MessageCircle` ask · `Square` stop · `ArrowDown` new answer · `Copy` · `Volume2` listen · `Flag` report · `Ellipsis` more |
| Tournaments | `Trophy` · `Users` players · `Lock` private · `Clock` time left · `Eye` spectate · `Swords` pairing · `Crown` leader |
| System | `Info` · `CircleCheck` good · `TriangleAlert` warn/error · `CircleAlert` field error · `Wifi`/`WifiOff` · `Wrench` maintenance · `Mail` · `LifeBuoy` help · `ShieldCheck` security · `LogOut` · `Search` · `X` close/remove · `ExternalLink` · `Eye`/`EyeOff` password |
| Learn | `Play`/`Pause` · `ChevronFirst/Left/Right/Last` stepper · `CheckCircle2` done |
| Rows and CTAs | `ArrowRight` forward (16) · `ChevronRight` settings rows (14) · `ChevronDown` disclosure/select (16) · `Check` selected |

Sign-in buttons use the providers' own multi-colour marks under their brand rules (Google always; Apple is behind an env switch on the web, `W/components/auth/OAuthButtons.tsx:3`; the iOS app needs it).

---

## 8. The board

Files: `W/components/board/board.css`, `Board.tsx`, `SquareLayer.tsx`, `OverlayLayer.tsx`, `PieceLayer.tsx`, `ArrowLayer.tsx`, `BadgeLayer.tsx`, `PromotionPicker.tsx`, `geometry.ts`, `useBoardInput.ts`.

### 8.1 Geometry

- Phone: board width = screen width, edge to edge. Landscape/tablet: at most 760 in play, 600 in review on iPad portrait. Minimum 220.
- **[NATIVE]** Snap: `square = floor(width × scale / 8) / scale`; centre the remainder. This removes seams between gradients.
- 1 border `#FFFFFF @ .2`, `shadowBoard`. Whole board at 90 % opacity when "dimmed" (locked zones).
- Dark square when `(fileIndex + rankIndex)` is even with a = 0 and rank 1 = 0 (a1 is dark).
- Draw everything in one `Canvas` (squares, marks, coordinates, arrows) with piece layers above; it must hold 60 fps on low-end Android during a drag.

### 8.2 Squares

Each square: linear gradient from top-left to bottom-right, edge → centre at 50 % → edge, plus an inset bevel.

| Theme id (`board.theme`) | Label | Light edge / centre | Dark edge / centre | Coordinate on light / on dark |
|---|---|---|---|---|
| `graphite` (default) | Graphite | `#E5E5E5` / `#F5F5F5` | `#262626` / `#171717` | `#737373 @ .7` / `#A1A1A1 @ .7` |
| `walnut` | Walnut | `#DDD4C3` / `#E9E2D4` | `#836C5A` / `#8F7865` | `#6E5846 @ .85` / `#E9E2D4 @ .85` |
| `sage` | Sage | `#D6DAC9` / `#E3E6D8` | `#6B7B5F` / `#77876A` | `#5F6E52 @ .85` / `#E3E6D8 @ .85` |
| `contrast` | High contrast | `#ECE5D6` / `#F6F1E6` | `#243F58` / `#2C4A66` | `#2C4A66` / `#F6F1E6` |

(`globals.css:373-378, 638-664`; labels `W/features/settings/summaries.ts:95-100`.)

- Bevel, light square: inset 1,1 blur 2 `#000 @ .08`; inset -1,-1 blur 1 `#FFF @ .9`. Dark square: inset 1,1 blur 3 `#000 @ .4`; inset -1,-1 blur 2 `#FFF @ .05`. **[NATIVE]** pre-render the light and dark square once per theme and size as bitmaps and tile them.
- Dark app theme with "Dim the board" on (`appearance.dimBoardInDark`, default true): brightness ×.85 on the squares only, never on pieces, never on thumbnails.

### 8.3 Coordinates

Mono 500, size clamp(7, 2 % of board, 12), inset .6 % of the board. Ranks at the top-left of the left column, files at the bottom-right of the bottom row. Setting `board.coords`: `off | outside | inside` (default inside). Outside: colour `textSoft`, rank 1.4em left, file 1.5em below; on phones that needs a margin of about 16 and shrinks the board. Contrast of inside coordinates is 2.6-4.0:1: they are a visual aid only; the accessibility label carries the square name.

### 8.4 Marks, bottom to top

1. **Last move** (both squares): graphite/walnut/sage light squares `#FFD230 @ .3`; dark squares `#B45309 @ .25` in the light app theme, `#F59E0B @ .25` in dark. Contrast theme: `#E8AA28 @ .6` on both. Setting `board.lastMove`.
2. **Highlights** (explanations), light / dark theme alpha: green `#6EBB8C` .40/.30 · red `#D2786E` .38/.28 · blue `#78A0D2` .38/.28 · orange `#DCAA64` .40/.30 · purple `#AA82C8` .35/.25 · yellow (default) `#EBB93C` .38/.28.
3. **Selection:** `#FDE68A @ .45` plus inset 3 `#D97706 @ .85`.
4. **Premove squares:** `#8A5A12 @ .38`.
5. **Check:** radial gradient on the king's square: `#A3412E` .95 at 0, .55 at 38 %, 0 at 72 %.
6. **Ring:** inset 3 in the given colour (trainer hints, review).
7. **Drop target** under a drag: inset 3 `#1A1A1A @ .35`. **[NATIVE]** also show a 2× square-size circle at 12 % black under the finger.
8. **Legal move:** centred dot, diameter clamp(10, 3 % of board, 18); `#171717 @ .25` on light, `#FFFFFF @ .25` on dark squares.
9. **Legal capture:** the code draws **four corner triangles** in `#DC5050 @ .45`, right triangles whose legs are 32 % of the square's side (the CSS stop is 16 % of the diagonal gradient, `W/components/board/OverlayLayer.tsx:10-13`). The settings copy says "rings for captures". Follow the code, and write the native copy as "Dots for moves, corners for captures".
10. **Pieces**, then the ghost.
11. **Ghost** (premove or queued move): 2 dashed `#8A5A12 @ .9` outline inset 4, piece at 50 % opacity inset 10 %.
12. **Arrows** (layer 10), then **badges** (layer 20) above the pieces.

Focus ring (keyboard, switch control): inset 2 `#1A1A1A` + next 2 `#FFFFFF`.

### 8.5 Pieces

> **Owner decision, 2026-12-25 (ARCHITECTURE R17):** the apps use these repo images. Ignore the notes below that say they must not ship or that a new vector set replaces them.

- Twelve PNGs, **150×150**, `W/public/chess-icons/{w,b}{k,q,r,b,n,p}.png`. Drawn at 85 % of the square (7.5 % padding); setting Large = 93 % (3.5 % padding). (critic) The apps load high-resolution masters of the same art from `packages/native-design/pieces` (`piece_wk` … `piece_bp`) and draw them at these same sizes; the shadow is drawn by the app (`ARCHITECTURE.md` R17).
- Drop shadow: y 2, blur 3, black .3 (white pieces) or .5 (black pieces). Lifted: y 6, blur 6, .35. Setting `pieces.shadow: classic | flat` (flat = none). `pieces.size: standard | large`. `pieces.set` accepts only `replaychess`.
- Resolution: a 440 pt wide phone at 3x needs 140 px (153 px on Large) and a 760 pt iPad board at 2x needs 161 px, so 150 px is at its limit on phones and soft on tablets. A vector set fixes this.
- **[OWNER] Origin and licence are unknown.** `W/content/legal/licenses.ts` lists `public/chess-icons/*.png` and `public/sounds/*.webm` as "source is not recorded … replace or document before launch". See §16.

### 8.6 Arrows

In an 800×800 space over the board: shaft 18 with round caps, start inset 20 from the square centre, tip inset 14, head length 42, half-width 26. Knight moves bend as an L, long leg first. Default shaft `#FBBF24 @ .45`, head `#FBBF24 @ .55`. Engine-line colours, shaft 50 % / head 65 %: pv1 `#6EBB8C`, pv2 `#78A0D2`, pv3 `#DCAA64`, pv4 `#AA82C8`, pv5 `#D2786E`. Named: green = pv1, blue = pv2, yellow and orange = pv3, purple = pv4, red = pv5.
Drawing on touch: long-press 350 ms with at most 8 of movement, then drag, only while moves are locked (study phase): green.

### 8.7 Move-quality badges

> **Owner decision, 2026-12-25 (ARCHITECTURE R20):** the apps use the SVGs of `W/public/board_icons/svg`, like the web. Ignore the [NATIVE] note below about redrawing them.

Disc of 34 % of a square at the destination's top-right corner, offset 9 % outside it, clamped inside the board. 16 in the phone strip, 18 in the move list, 22 in the count table. One badge on the board at a time. Never during a live game.

| Key | Label | Symbol | Disc (DS token) | White symbol contrast |
|---|---|---|---|---|
| brilliant | Brilliant | `!!` | `#19A69F` | 3.0 |
| great | Great | `!` | `#5B8BB5` | 3.6 |
| best | Best | star, filled | `#7D9D3E` | 3.1 |
| excellent | Excellent | thumbs-up, filled | `#7D9D3E` | 3.1 |
| good | Good | check, bold | `#83997A` | 3.1 |
| book | Book | open book, filled | `#A88865` | 3.3 |
| forced | Forced | arrow right, filled | `#83997A` | 3.1 |
| interesting | Interesting | `!?` | `#5B8BB5` | 3.6 |
| inaccuracy | Inaccuracy | `?!` | `#B68E33` | 3.0 |
| mistake | Mistake | `?` | `#CE8025` | 3.1 |
| miss | Miss | x, bold | `#E06B4F` | 3.3 |
| blunder | Blunder | `??` | `#CA3431` | 5.2 |

Labels: `W/features/review/quality-labels.ts`. Glyphs: Geist Mono 700 at 50 % of the disc, -.06em. Other symbols at 58 %. Disc edge: 1 below `#000 @ .18`, inset -1 `#000 @ .12`.

**Two versions exist.** The web board draws the SVGs in `W/public/board_icons/svg` (map in `W/components/board/BadgeLayer.tsx`, `badge-icons.ts`), whose fills are different: brilliant and great `#1BADA6`, best and excellent `#96BC4B`, good and forced `#96AF8B`, book `#A88865`, inaccuracy `#F7C045`, mistake `#E58F2A`, missed win `#DBAC16`, blunder `#CA3431`. White on those is 1.7-2.8:1 except blunder and book.
**[NATIVE] Draw the badges from the DS table above, in code, with Phosphor symbols (MIT: star, thumbs-up, book-open, arrow-right in fill weight; check, x in bold weight).** They pass 3:1, are vector, and do not depend on the open question about the SVG files (§16).

End-of-game badges on the kings (web files): win `winner` (gold disc `#DBAC16`, crown); lost by mate `checkmate_{white|black}`; time or resignation `resign_{white|black}`; draw `draw_{white|black}` (½). Native: redraw as the same discs: winner = gold with a black crown; the others `#312E2B` with white symbol on Black's king, `#F8F8F8` with black symbol on White's king; symbols `#`, flag, `½`.

### 8.8 Promotion picker

A column on the promotion file: Queen, Rook, Bishop, Knight, then an "ESC" row of at least 32 (native: make it 48 with an X icon and "Cancel"). Opens downwards from the far rank; reversed when the pawn promotes at the bottom edge. Surface background, 1 dividers, first item with inset 2 accent ring, piece at 80 %. Backdrop `#1A1A1A @ .28` over the board; tapping it cancels.

### 8.9 Input

- Tap a piece, then a target; or drag after 4 of movement (native: use 8 dp/pt touch slop). A dropped piece lands without a slide. Setting `board.input: click | drag | both`.
- While dragging on a phone lift the piece so it stays visible: scale 1.06 in the code; **[NATIVE]** also offset it up by .5 square.
- Illegal target: shake, sound `illegal`, and the reason in the status line.
- Tapping the premoved piece cancels the premove. `board.premove: off | one | three`. `board.autoQueen`, `board.tapConfirm` (default false both).
- System gestures: the board is edge to edge, so exclude it from Android back gestures (`systemGestureExclusion`, limited to 200 dp per edge) and set iOS `defersSystemGestures(on: .horizontal)`; keep the interactive back swipe off on the live game screen.

### 8.10 Small boards

- **MiniBoard** 56 (range 44-120): flat squares light `#E9E2D4` / dark `#8F7865` in light theme, `#D8CFBF` / `#68574A` in dark; last move `#E1B84A @ .42` / `#E6BC46 @ .42`; no coordinates, no bevel, pieces at 90 %. Never the pure grey board in lists.
- **Lesson/article board:** the same colours, coordinates `#6F5C4C` on light and `#E9E2D4` on dark squares, selection `#4C7697 @ .42` / `#5E90B5 @ .45`.
- An invalid position renders a `fill` square with "Board unavailable".

### 8.11 Accessibility of the board

Each square is an element: "e4, white knight" or "e4, empty", with "legal move" when it is a target and "selected" when chosen. The board's own label: "Board. You are White." A live region speaks the opponent's move in words. Offer a text move field when VoiceOver/TalkBack runs (the web has one, `W/components/board/MoveInput.tsx`, desktop only).

---

## 9. Game furniture

### 9.1 Stage on a phone (top to bottom)

Safe area → top bar 44 → opponent bar 44 → board (width × width) → own bar 44 → strip/status zone (at least 64, takes the rest) → control bar 56 → bottom safe area. When the stage is 620 or less tall (small phones), bars are 40 and clocks 17.
Android boards use top bar 48 and tab bar 64 with status bar 36 and gesture bar 24 (`V3AndroidPlayHub`); the web keeps 44/56 everywhere. **[NATIVE] Android uses a 48 top bar, iOS 44.** (critic) The tab bar is 56 plus the safe area on both platforms (`ARCHITECTURE.md` R19), not 64 on Android.

### 9.2 Player bar

Avatar 32 · name 14 · rating mono 12 (`1184`, provisional `1184?`, bot `≈1400`) · sub-line 12 mono `textSoft` ("Your move", "Thinking", "+3 material", "Low time") · clock at the right. Side to move: a 2 accent rule on the edge next to the board. Disconnected: 55 % opacity plus a ring chip (22 ring, `warn`, "0:30"). After the game a tag WON (good) / LOST (bad) / DRAW (soft) before the clock.

### 9.3 Clock (`game.css` `.g-clk`, `P/game-core/src/clock/format.ts`)

Mono 500 20, tabular, min width 84, padding 4×10, border 1. Text: `m:ss`; from one hour `h:mm:ss`; under 10 s `0:09.6`; zero `0:00`; untimed `–`; study phase `STUDY`; unknown `–:––` hidden.

| State | Background | Text | Border |
|---|---|---|---|
| idle / not started | surface | textSoft | borderStrong |
| waiting | surface | text | borderStrong |
| running | accent | onAccent | accent |
| running, 60 s or less | warn | onStatus | warn |
| running, 20 s or less | bad | onStatus | bad |
| stopped at zero | surface | bad | bad @ .5 |

Colour changes ease over 200 ms. The 10 s alert (sound and haptic) fires once and re-arms above 11 s (`LOW_TIME_MS` 10 000, `LOW_TIME_REARM_MS` 1 000).

### 9.4 Countdown ring

36-unit viewBox, radius 15, stroke 3, starts at 12 o'clock, track `border`, bar `accent` (or `warn`). Digits `0:30` beside it; the last 5 seconds in `bad` with the 1.08 beat.

### 9.5 Move strip and list

- Strip: the last 8 plies, 44-high targets (48 Android), mono 14; current ply = accent fill and onAccent; a list button opens a 60 % sheet titled "Moves".
- List: columns 34 / 1fr / 1fr, rows 44 on touch, move number mono 12 `textSoft`. "Game starts here" divider: mono 10, .14em, `warn`, dashed line. Legend's earlier moves in `sky500`.
- Review strip: 48 tall, mono 13, current ply accent @ .14, badges 16.

### 9.6 Eval

- Phone: horizontal bar **96×8** in the opponent's row, track `#2A2A2A`, white share `#D9D4CB`, mirrored when viewing as Black.
- Tablet: vertical 14 wide, 8 from the board, track `#2A2A2A`, border `borderStrong`, white share `#ECE9E3` from White's side, midline `#A0A0A0 @ .8`.
- Graph: full width × 72 (viewBox 540×72), `bg` fill, 1 border; line accent 1.5; area accent @ .12; midline text @ .2; ticks 2 wide in the badge colour for inaccuracy, mistake, miss, blunder, brilliant; dashed 3-3 line at the current ply. Axis labels mono 11. Native: scrub with a finger, haptic tick per ply.
- Score text: signed pawns with one decimal in bars, two in engine lines; `M3` for mate; always from the viewer's side.

### 9.7 Control bar

56 tall, equal columns, icon 18 above a 12 label, `text`; disabled `textDisabled`; pressed `fill`; active `accent`/`onAccent`. Live game (critic, corrected from `W/features/game/screen/GameActions.tsx:305-352`): Back, Next, Offer Draw, More when playing online; Hint, Undo, More in a bot game; other states in `03` §13.3. Flip is inside More, except for spectators and a finished game's own bar. More menu: Resign… (danger), Abort Game, Offer Draw, Flip Board, Sound · On/Off, Board Settings. Review bar: 44 / 1fr / 44 / 44, gap 8, padding 8×16, total 64.

(critic) **Offline chip** (`W/components/shell/OnlineChip.tsx`), in no other spec: a tag in the warn tint with the Lucide `WifiOff` icon in the top bar slot, "Offline" while there is no connection, then "Back online" for 3 s (4 s with the web's offline shell switched on), announced politely to screen readers. Use it on every tab root; game screens use their own reconnecting line instead (`03` §13.4).

### 9.8 Offer bar and status

Offer bar: `fill` background, top border, 13 text ("knightowl_88 offers a draw"), buttons Decline (secondary) and Accept (primary), 44 high. Resign: a sheet, title "Resign this game?", body with the rating at stake, buttons Keep Playing (secondary) and Resign (danger). All strings: `W/features/game/copy.ts`.

### 9.9 Result card

Replaces the strip zone under the final board; never covers the board. Overline (Victory in `good`, Defeat in `bad`, Draw in `textSoft`, Cancelled) → serif title ("You won by checkmate", "You lost on time", "Draw by repetition") → method line 15 `textSoft` ("Checkmate · move 17") → rating line mono 12 ("Blitz 1184 → 1192 (+8)", minus is U+2212) → slots in this order: rating, tournament, accuracy, bank, coach, legend → actions pinned at the bottom: primary 48 high, then a row of 44 controls (Rematch, New Game, Share). If it does not fit, a "More Below" button scrolls it.

---

## 10. Components

Touch target rule **[NATIVE]**: 44×44 pt on iOS, **48×48 dp on Android** (the web's 44 becomes 48; the drawn box may stay smaller with an invisible target).
Pressed feedback: neutral controls turn `fill`, accent controls turn `accentPressed`, danger `#7F3123`. Android: no circular ripple; use a bounded rectangular indication in `text @ .08`.

| Component (web file in `W/components/ui/`) | Phone dimensions | Look and states |
|---|---|---|
| **Button** `button.tsx` | sm 36 (target 44), md 44, lg 48; text 14; gap 8; icon 16; radius 0 | **primary** accent/onAccent 500, side padding 18, disabled accent @ .35 · **secondary** surface, 1 borderStrong, padding 14, disabled text textDisabled, toggled = accent · **text** underlined, offset 3, underline 25 % · **danger** `#A3412E` with white, disabled 35 % fill and 55 % text · **dangerOutline** bad text, bad @ .45 border · **control** 13 text, padding 10 · loading: 14 spinner replaces the icon, width held, taps ignored |
| **IconButton** | 44 (48 Android; lg 48 on iOS) square, icon 16-20 | outline / ghost (textSoft) / solid accent; open or on = accent fill; label is mandatory |
| **Chip / ChipGroup** | 44 high (48), padding 14, text 14; mono grid chips 13, gap 6 | 1 borderStrong; on = accent fill; single-choice groups never deselect; removable chip has a 14 X |
| **Tag** | sm: mono 10, padding 2×6; md: 11, 2×8; tint: min height 28, padding 10 | tones neutral, good, warn, bad (45 % border), ink (accent fill) |
| **CountBadge** | 16 high pill, mono 10 | accent fill, max "99+" |
| **Tabs** | underline: 44 high, 13, 2 accent underline, active 500 · overline: 48, mono 11 caps | overflow scrolls sideways and brings the active tab into view |
| **Segmented** | 44 high, 13, equal or hugging, 1 borderStrong with dividers | checked = accent fill |
| **Card** | padding 14 / 16-18 / 20; header min 44 with overline and bottom rule | surface, 1 border; interactive pressed = fill |
| **Row** (hub) | min 64, padding 16×6, gap 12, icon 20, title 14/500, subtitle 13 textSoft, trailing arrow 16 | bottom hairline except the last |
| **Row** (settings) | min 52, 20 icon column, 14 chevron, value 13 textSoft at right | groups separated by overline titles |
| **Sheet** | bottom, radius 0, top border, grabber 36×4 borderStrong round, max 90 % (detents auto, 60 %, 90 %), overline title, 36 ghost X, body padding 16, gap 10 | scrim; **[NATIVE]** drag to dismiss (the web has none). iOS `presentationCornerRadius(0)`, own grabber; Compose `ModalBottomSheet(shape = RectangleShape)` |
| **Dialog** | width min(440, screen - 32), padding 24, footer 24×14 with top border | borderStrong, shadowModal, serif heading; focus starts on Cancel; on phones prefer a sheet, keep dialogs for destructive confirms |
| **Toast** `toast.tsx`, `W/app/components/ThemeAwareToaster.tsx` | bottom, above the tab or control bar +8, side margin 16, max width 380 (440 tablet), min height 48, padding 14/8, icon 16, text 14, one at a time | surface, borderStrong, shadowToast, 2 accent @ .5 timer bar; action button 44; no close button; swipe to dismiss. See §10.1 |
| **Banner** | bar: min 44, 13, padding 10×14 · note: 14/1.45, padding 12×14 | info surface/border; good, warn, bad: tinted background, 45 % border, coloured icon, body text stays `text` |
| **Field + Input** | label 13/500, gap 6, input 44 (auth 48), padding 12, text 16; hint 12; error 13 with 14 icon | borderInput; focus 2 `text`; invalid = bad border + inset 1; disabled = fill |
| **Code input** (auth) | 6 boxes, gap 8, 52-56 high, mono 500 24 centred | one text field underneath for autofill |
| **Textarea / composer** | min 48, grows to 108, text 16 | send button 48×48 |
| **Select** | as Input with a 16 chevron | native: open a menu or sheet |
| **Slider** | 44 high target, track 4 accent/border, thumb 20 (native: square is allowed, round is accepted on the web), ticks mono 11 | haptic per step |
| **Switch** | 44×26 track, 18 thumb, x 3→21 | on: accent track, onAccent thumb; off: surface track, switchOffBorder, thumb borderInput; disabled .45. Row min 56, title 15, note 13. Custom-draw on both platforms |
| **Checkbox** | 18 box in a 44 row, check 14 at 2.5 | accent when on |
| **RadioCard** | row min 56, ring 18 (1.5), dot 8; swatch grid min 112 wide | checked accent border + inset 1 |
| **Menu** | min 240 wide, items 44 (48), icon 16, trailing check | surface, borderStrong, shadowPop; danger item in `bad`. On phones a sheet with rows is preferred |
| **Popover / InfoButton** | 320 wide, padding 16; on phones a small sheet | ⓘ 36 ghost, 44 target |
| **Avatar** `avatar.tsx`, `avatar-gradient.ts` | 28, 32, 36, 56, 72 circles | see §10.2 |
| **Progress** | 2 or 4 high; stacked 8 | track border, fill accent; stacked good / textMuted / bad |
| **Skeleton** | row 56 with 44 thumb; player bar 48 | fill + shine; screen reader hears "Loading…" once |
| **Spinner** | 12 / 14, ring 2, gap at the right | current colour |
| **EmptyState** | page: 3 dashed ghost rows of 44 (opacity 1 / .73 / .45), optional 40 disc with 18 icon, serif 36, body 15 textSoft (max 448), one primary, one text link · card: serif 24, no ghosts | see §12 |
| **Disclosure** | 44 row, chevron 16 rotates | |
| **PageHeader** | padding 16; overline, serif title, inline ⓘ; actions right, gap 10 | |
| **ActionBar** | §9.8 | |
| **Top bar** `W/components/shell/TopBar.tsx` | 44 (Android 48), no bottom line; root: logo 28 + wordmark 20 · detail: ChevronLeft 20 + parent label (max 112) · title centred 15/500 · right: 32 avatar in a 44 target opening the Account sheet | background `bg` |
| **Tab bar** `W/components/shell/TabBar.tsx` | 56 + bottom inset (critic: 56 on Android too, R19), top hairline, icon 20 at 1.75, label 11, gap 2 | textSoft; current `text` and 600; no pill, no tint; Train can carry an 8 accent dot ("new weakness profile"; critic: shown while `badges.weaknessReady` is true and flag `weakness` is on, cleared by the weakness seen call, `W/components/shell/useTrainDot.ts`). Bars are opaque: not the iOS 26 glass bar, not the Material 3 pill |
| **SubNav** | 44, text 13, gap 24, 2 accent underline, scrolls sideways | Play: Play, Tournaments · Learn: Legends, Openings · Train: Today, Mistake Bank, Puzzles, Weakness Profile |
| **Offline chip** | tag style with WifiOff 14 | "Offline · cached pages still work"; "Back online" for 4 s |

### 10.1 Toast kinds

| Kind | Icon | Colour | Time |
|---|---|---|---|
| success | Check | good | 3 s |
| info | Info | text | 3 s |
| warning | WifiOff | warn | 8 s |
| error | TriangleAlert | bad | 8 s |
| achievement | Trophy (native: the 3D medal at 32) | accent | 6 s |
| undo | Undo2 + "Undo" button | text | 6 s |

One sentence, the object first, sentence case. During a game: text only, no buttons.

### 10.2 Avatars

Image, else initials on a gradient (135°, top-left → bottom-right), serif, white, shadow 0,1,1 `#000 @ .18`, inset hairline `#000 @ .08`. Initial sizes 12 / 14 / 15 / 24 / 28 for the five sizes. Pairs: `#DDD6E2→#82748F`, `#D6DDE2→#6F8796`, `#E6DCC2→#A98A43`, `#E4D3CF→#A06F62`, `#D8DDCF→#7C8A6A`, `#E2D6C6→#A88C6D`.
Index = FNV-1a 32-bit of the seed's UTF-16 code units (offset `0x811C9DC5`, prime `0x01000193`, unsigned) mod 6. The seed is the player's reference id, or the name when there is none; use the same seed so the colour matches the web. Initials: first letter or digit of the first two words, uppercase, `?` when empty.
Variants: neutral (`fill`, borderStrong, mono 11) for the signed-in user's small avatar and engines; ink (accent fill, mono) for "you" and for legends without a licensed portrait (52 on cards, 72 in the hero).

### 10.3 Paywall and membership pieces

- **Prices** (`W/lib/billing/plans.ts`): plan name "Coaching"; $5 a month, $50 a year ("Yearly −17%"), Lifetime $200 once; 7-day free trial. In a store app the shown price must come from the store product, not from these constants.
- **Plan card:** surface, accent border with a 2 top edge, padding 18, gap 10; name and price on one baseline, price serif 40, "/mo" sans 14 textSoft; feature list 14 with 16 checks, gap 6-10.
- Features (`W/lib/billing/copy.ts:72-78`): Analysis of every Chess.com game you play · Your recurring mistakes, found and ranked · Daily puzzles built from your own mistakes · Your Weakness Profile · Ask the coach about any move, fair use applies.
- **Monthly / Yearly:** Segmented, min 76 per segment, saving in mono 11.
- **CTA** 48 high, full width; terms line 12 textSoft under it ("Then $5/month. Cancel before 6 Nov and you won't be charged.").
- **"What happens after you start"** table: rows 32, header 28, second column accent @ .04.
- **Renew sheet** (in place, not modal): grabber, serif 22 heading, 14 body, 48 primary, then rows with an 18 icon ("Engine line only", "Not now · Your games and reviews are saved"). Reasons: `trial_available`, `trial_used`, `expired`, `payment_failed`, `paused`; copy in `W/components/billing/RenewSheet.tsx`.
- **Payment banner** strings: `W/components/shell/ShellBanners.tsx`.

### 10.4 Onboarding frame

Header 44 (back arrow, centred overline label, Sign Out), four progress segments 3 high with gap 4, body padding 18/16/12, footer pinned with a full-width 48 primary and Skip under it. Steps: Welcome, Link, Confirm, Level, Goals, Plan, Activating, Done. Goal chips: Stop blundering, Learn openings, Improve endgames, Study legends, Play friends (preselected: first and fourth). Daily time: 5, 10, 20 min (default 10). Strings: `W/components/onboarding/*.tsx`, `W/lib/onboarding/day-preview.ts:31-45`.

---

## 11. Settings that change the look

All are synced through `GET/PATCH /api/me/preferences` (`W/app/api/me/preferences/route.ts`; schema `P/contracts/src/http/preferences.ts:92-131`).

| Leaf | Values (default first) | Setting copy |
|---|---|---|
| board.theme | graphite, walnut, sage, contrast | names in §8.2 |
| board.coords | inside, outside, off | Coordinates · Files and ranks on the board |
| board.lastMove / legalMoves | true | Highlight last move / Show legal moves |
| board.orientation | auto, white | Board orientation · For games you play as Black |
| board.input | both, click, drag | Move input |
| board.premove | one, off, three | Premoves · Timed games against people only |
| board.autoQueen / tapConfirm | false | Always promote to a queen / Tap twice to confirm a move |
| pieces.shadow / size / animation | classic, flat / standard, large / normal, fast, off | |
| pieces.materialDiff | true | Show material difference |
| sound.volume | 60 (0-100, step 5) | Master volume |
| sound.board / lowTimeTick / coachVoice / voiceRate | true / true / true / "1" ("0.9", "1.2") | |
| appearance.theme | system, light, dark | |
| appearance.dimBoardInDark | true | Dim the board in dark mode |
| appearance.motion | system, reduce, full | Motion |

Device-only, not synced: haptics on/off (unless the optional backend change in §15 is made). `singleKeyShortcuts` is hidden on phones. The settings preview board uses FEN `rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10`.

**Sounds.** Eleven files in `W/public/sounds/`: move, capture, castle, check, promote, premove, illegal, tenseconds, game-start, game-end, notify. (critic) Do not ship or convert these files: the apps use the new set in `packages/native-design/sounds`, same names (`ARCHITECTURE.md` R13). One cue per move, priority check > promote > castle > capture > move; opponent's moves at gain .7; spectators hear only game-end; notify for a draw offer, a rematch offer and an opponent disconnect. Play as ambient audio: respect the silent switch, mix with music.

---

## 12. Every empty, error and success screen

| Screen | Title | Body | Action | Art id (§13) |
|---|---|---|---|---|
| Home, no games | No games yet | Your games appear here after you play or import them. | Import My Chess.com Games | `empty-games` |
| Profile games | No games yet | (same) | Play a game | `empty-games` |
| Profile games, filtered | No games match | Clear a filter to see more games. | Clear filters | none |
| Mistake Bank, empty | Your mistakes will land here after you review a game | Every review adds the moments where a better move was there. … | Play a Game to Fill Your Bank | `empty-bank` |
| Bank, caught up / session empty | All Caught Up | Nothing is due right now. Your next positions come back on their schedule. | Train {theme} While You Wait | `caught-up` |
| Bank, daily cap | Today's Reviews Are Done | You reviewed today's positions. The rest come back tomorrow, … (rewrite: the web copy says "FSRS", which players do not know) | Back to Train | `caught-up` |
| Bank, filters | Nothing Matches These Filters | No position in your bank matches this filter. … | Clear | none |
| Weakness Profile, too few games | from `W/components/train/weakness/copy.ts` | progress "14 of 20 games" | Import games | `empty-weakness` |
| Coach, no game | The Coach Needs a Game to Look At | Play a game or import yours, and the coach will go through it with you. | Play a Game | `coach` |
| Coach, load error | The Coach Couldn’t Load | Check your connection and try again. | Try Again | `offline` |
| Tournaments | No tournaments right now / Nothing scheduled yet / No finished tournaments | New arenas open most evenings. | none | `empty-tournaments` |
| Legends / positions | No Legends Yet / No Legend Positions Yet | … | Browse Legends | `legend` |
| Opening search | No opening matches “{q}” | Try an ECO code like C50, a few moves like e4 e5 Nf3, or part of a name. | Clear Search | none |
| Milestones | (none) | Your first milestones appear after your first reviewed game. | none | `milestone-locked` |
| Review missing | We Couldn’t Find That Review | The link may be wrong, or this game isn’t one of yours. | Back to My Games | `error-404` |
| Review / games error | This Review Didn’t Load / Your Games Didn’t Load | Something went wrong on our side. Your moves and grades are safe. | Try Again | `error-500` |
| Offline | board V3iPhoneOffline | | Try Again | `offline` |
| Maintenance / update required **[NATIVE]** | | | | `maintenance`, `update` |
| Session summary | from the server (`title`, `subtitle`, `eyebrow`, `variant: default/perfect`) | stat tiles | Continue With Puzzles | `session-done`, `session-perfect` |

The web's only illustration today is `W/components/system/FallenKing.tsx`: a 2×2 board (104 on phones; squares `#8A8A8A`/`#E2E2E2`), the white king upright and the black king rotated -78°. Keep that idea as `error-404`.

---

## 13. Icon and illustration list for the 3D artist

### 13.1 Rule: flat or 3D

- **Flat vector** for anything a thumb uses or 32 and smaller: tab bar, buttons, rows, menus, tags, status, notifications. This keeps the "outline only, no duotone" rule.
- **3D rendered** only for a moment: one image per screen, 48 or larger, never inside a button, never during a live game, never next to another 3D image except in the milestone grid.
- 3D art is decorative: hidden from the screen reader; the title next to it carries the meaning.

### 13.2 Art direction (one Blender scene file, one light rig)

- **Subject language:** carved chess objects on a small square plinth of board squares. Staunton shapes, simplified. No faces, no characters, no text baked in, no money.
- **Materials:** satin graphite `#262626`, warm ivory `#E9E2D4`, walnut `#8F7865`, brushed silver (from the logo). One small accent in brass `#C9A227` only for achievements and stars. No neon, no glass, no purple. Status colours only as a small detail: good `#4F6B3A`, bad `#A3412E`, warn `#8A5A12`.
- **Camera:** 85 mm, 3/4 view, yaw 35°, pitch 25° down, same for all. Object fills 80 % of the frame, plinth on the same baseline.
- **Light:** soft key from top-left (matches the bevel of the board), weak fill right, thin rim for the dark theme. Contact shadow only, in its own pass.
- **Edges:** 2-4 % bevels; objects may be rounded, the plinth is square (the app is square).
- **Two variants per image:** light theme (soft shadow on transparent) and dark theme (rim light, no shadow, graphite lifted to `#3A3A3A` so it reads on black).
- **Deliverables:** `.blend` with linked rig; master 2048×2048 PNG with alpha, sRGB; exports at the pt/dp size ×1, ×2, ×3 (iOS) and WebP at 1.5, 2, 3, 4 (Android). Budget 120 KB for each 3x image, 6 MB for the set per platform. Names `art_<id>_{light|dark}`.
- **Test at 48:** the silhouette alone must be recognisable.

### 13.3 The list

F = flat vector, 3D = rendered. Sizes in pt/dp.

**App identity**

| Id | Meaning | Where | Size | Type |
|---|---|---|---|---|
| `app-icon` | ReplayChess | iOS home screen, App Store | 1024×1024, no alpha, no rounded corners; light, dark, tinted variants (layered for Icon Composer) | 3D (silver knight), must read at 29 |
| `app-icon-android` | same | launcher | adaptive: foreground and background layers 108×108 dp, artwork inside the centre 66 | 3D |
| `app-icon-mono` | knight silhouette | Android themed icon, iOS tinted base | 108 dp, one colour | F |
| `play-store-icon` | same | Play listing | 512×512 PNG | 3D |
| `feature-graphic` | the brand scene | Play listing | 1024×500, no alpha | 3D |
| `notif-small` | knight head, solid | Android status bar | 24 dp, white on transparent, no detail | F |
| `splash` | knight mark | launch screen | iOS: 96 mark centred on `bg`; Android 12+: 288 dp canvas, mark inside the 192 circle | F, or the icon layer |
| `brand-mark` | logo beside the wordmark | top bar, sign-in | 28, 48 | the existing logo |

**Navigation and entry points**

| Id | Meaning | Where | Size | Type |
|---|---|---|---|---|
| `tab-home`, `tab-play`, `tab-train`, `tab-learn`, `tab-review`, `tab-profile` | destinations | tab bar | 20-24 | F (Lucide, §7.2) |
| `entry-online` | two clocks or two facing pawns | Play hub, Online | 56 | 3D |
| `entry-bot` | a rook with a gear crown | Play hub, Bot | 56 | 3D |
| `entry-friend` | two kings and a link ring | Play hub, Friend; challenge link screen | 56, 120 | 3D |
| `entry-legend` | crowned king on a book | Play hub, Legend; Learn | 56, 120 | 3D |
| `entry-tournament` | trophy cup on a board plinth | Tournaments | 56, 120 | 3D |
| `entry-bank` | small vault or drawer with pawns | Train, Mistake Bank card | 56 | 3D |
| `entry-puzzles` | puzzle piece cut from a board square | Train, Puzzles | 56 | 3D |
| `entry-weakness` | target board with one marked square | Train, Weakness Profile | 56 | 3D |
| `entry-openings` | open book with a move tree | Learn, Openings | 56 | 3D |
| `entry-lesson` | lectern with a knight | Learn, lessons | 56 | 3D |
| `coach` | bishop with a speech plate | coach intro, coach empty | 72, 120 | 3D |

In dense lists (Train rows, Settings) the same ideas stay as the 20 Lucide icons.

**Onboarding**

| Id | Meaning | Where | Size | Type |
|---|---|---|---|---|
| `onb-welcome` | the knight on its plinth, or the live legend board | Welcome | 200 (the web shows a real board; keep it if space allows) | 3D |
| `onb-link` | two boards joined by a cable | Link account | 160 | 3D |
| `onb-level` | pawn, knight, queen as steps | Level | 160 | 3D |
| `onb-goals` | five small objects, one per goal, 48 each: shield (stop blundering), book (openings), king and pawn (endgames), crown (legends), two pawns (friends) | Goals chips or cards | 48 | 3D |
| `onb-plan` | calendar page with a board square | Plan | 160 | 3D |
| `onb-importing` | pawns moving into a tray | Activating, import progress | 160; optional 24-frame loop | 3D |
| `onb-done` | knight and a green check plate | Done | 160 | 3D |
| `notif-permission` | bell on a square plinth | push permission primer | 160 | 3D |

**Results and sessions**

| Id | Meaning | Where | Size | Type |
|---|---|---|---|---|
| `result-win` | standing king, brass detail | share card, optional in the result card | 72, 240 | 3D |
| `result-loss` | lying king | same | 72, 240 | 3D |
| `result-draw` | two kings face to face | same | 72, 240 | 3D |
| `badge-*` (12 move grades) | §8.7 | board, lists | 16, 18, 22, 34 % of a square | F |
| `badge-end-*` (win, mate, flag, draw) | §8.7 | on the kings | same | F |
| `session-done` | stacked pawns with a check | session summary | 120 | 3D |
| `session-perfect` | the same in brass | perfect session | 120 | 3D |
| `star` (on / off) | lesson score | lesson complete | 44, 16 | F: amber500 on, textDisabled @ .6 off, path in `W/components/learn/StarRating.tsx` |
| `podium-1/2/3` | steps | tournament results | step heights 96 / 64 / 44 | F (drawn) |

**Achievements** (`P/domain/src/milestones/definitions.ts:9-18`; the profile now shows a mini board or an empty square)

| Id | Kind | Title in the app | Idea |
|---|---|---|---|
| `ms-first-review` | FIRST_REVIEW | First game reviewed | magnifier over a pawn |
| `ms-reviews-100` | REVIEWS_100 | First 100 games reviewed | stack of score sheets |
| `ms-rating-peak` | RATING_PEAK | New Blitz high: 1420 | flag on a peak of squares |
| `ms-streak-7` | STREAK_7 | 7-day training streak | seven pawns in a row, last one brass |
| `ms-bank-50` | BANK_FIXED_50 | 50 mistakes fixed | repaired rook with a brass seam |
| `ms-mate-legend` | MATE_LIKE_LEGEND | Mate like Morphy | fallen king and a queen |
| `ms-legend-set` | LEGEND_SET | Play all 5 Kasparov positions | row of five crowns |
| `ms-podium` | TOURNAMENT_PODIUM | Top 3 in {tournament} | cup |
| `milestone-locked` | next goal | progress bar below | the same object in flat graphite, 45 % |

All 3D, at 56 in lists, 160 in a detail or share view, 32 in the achievement toast. They need no server change: map them by `kind`.

**Empty, error, system** (3D, 160 on a page, 96 in a card)

`empty-games` (empty board with one pawn) · `empty-bank` (open empty drawer) · `caught-up` (clock at rest with a check) · `empty-weakness` (target with no marks) · `empty-tournaments` (empty podium) · `legend` (crown on a stand) · `offline` (cable unplugged from a plinth) · `error-404` (lying king on a 2×2 board) · `error-500` (cracked rook) · `maintenance` (rook with scaffolding) · `update` (pawn being promoted) · `membership` (key with a knight bow; paywall header, 120) · `membership-ended` (the same key, unlit) · `account-delete` (none: use text only) · `study-locked` (padlock on a square; 56 on the study card, optional).

Total 3D: 1 icon scene + 1 feature graphic + 11 entry/coach + 12 onboarding (5 are small goal objects) + 5 results/sessions + 8 achievements (plus the locked treatment) + 14 empty/system = **52 objects**. Build order: app icon, 8 milestones, 11 entries, empty states, onboarding.

---

## 14. Voice and accessibility

### 14.1 Voice

- Confident and plain. Speak to the player as **you**; the product is **ReplayChess**, one word.
- Verbs first on actions: "Start Review", "Play This Position".
- **Title Case:** buttons, tabs, menu items, dialog titles, page titles, back labels (minor words a, an, the, to, of, for, and, or, in, on, at stay small). **Sentence case:** descriptions, toasts, banners, hints, status lines. (`docs/plan/phase-01a-spec.md` §3.11.) Some web strings break this ("No games yet"); native should use Title Case for empty-state titles.
- No emoji, no exclamation marks, no "Oops". Errors say what happened, what is safe, and what to do: "This Review Didn’t Load · Your moves and grades are safe. · Try Again".
- Precise chess: SAN (`Nxf7`, `O-O`), `+0.8`, `−1.3`, `M3`. Middle dot ` · ` joins facts. Real minus sign U+2212. Curly apostrophes.
- British spelling: Analyse, Colour, Licences.
- Never name the payment provider. Never promise rating gains.

### 14.2 Accessibility rules

1. Targets 44 pt / 48 dp, 8 between adjacent ones.
2. Text 4.5:1, large text and controls 3:1 (table in §2.4). `textMuted` and `textFaint` never carry information.
3. Colour is never alone: result words, badge symbols, tags with text, clock digits.
4. Dynamic Type as in §3.3; test at 200 %. Reduced motion as in §5. Bold Text (iOS): sans 400 → 500, 500 → 600; serif unchanged.
5. Every icon button has a label naming the action, not the picture. The ⋯ button lists its items ("More: Resign…, Flip Board").
6. Live regions: polite for opponent moves, toasts, coach answers when complete; assertive for draw/rematch offers, disconnects, and 30 s and 10 s on your own clock.
7. Order on the game screen: opponent bar, board, own bar, status, controls.
8. Sheets trap focus and return it to the control that opened them.
9. Full keyboard and switch use on iPad and ChromeOS with the focus ring of §2.1.
10. Avatar initials (white on light gradients) fail contrast: the name must always be next to them.

---

## 15. How to build it, and backend changes

**Token pipeline [NATIVE].** One `design-tokens.json` (colours light/dark, type, spacing, motion, board themes) generates a Swift file (`RC.color.textSoft`, asset-catalogue colours for widgets) and a Kotlin file (`RcTheme.colors.textSoft` through a `CompositionLocal`). Do not feed the palette into Material 3's `ColorScheme` roles beyond `background`, `surface`, `primary`, `onPrimary`, `error`; set `shapes` to rectangles and turn dynamic colour off. On iOS set `.tint(accent)`.

**Theme** follows `appearance.theme`; `system` follows the OS. Dark is true black, also behind the status bar and home indicator.

**Widgets, Live Activity, share cards** use the same tokens; the clock in a Live Activity uses the system timer text.

**Backend changes for design: none are required.** Optional:

1. Sync the haptics switch: add `haptics: boolean` (default `true`) to `SOUND_DEFAULTS` in `packages/contracts/src/http/preferences.plain.ts:55-62` and to `SoundPrefs` and `SoundPrefsPatch` in `packages/contracts/src/http/preferences.ts:115` and `:222`. Unknown keys are stripped today, so a client that sends it before this change loses it silently. No migration: preferences are a JSON document.
2. A new piece set or board theme needs its id in the same two files (`PIECE_SETS`, `BOARD_THEMES` lists), in `W/features/settings/summaries.ts:95`, and a CSS block in `globals.css:638`.
3. If the pieces or sounds are replaced (§16), replace them on the web too so the apps match, and update `W/content/legal/licenses.ts` (`UNKNOWN_SOURCE_MEDIA`) and `W/THIRD_PARTY.md`.

**Web defects found while writing this** (not native blockers): low-time clock text contrast in dark theme (§2.2); "rings for captures" copy (§8.4); "FSRS" in player copy (§12); badge SVG contrast (§8.7).

---

## 16. Owner decisions

(critic) Items 1 to 5 are answered in `ARCHITECTURE.md` (owner, 2026-12-25): the repo's piece images (R17), a new sound set (R13), the repo's badge SVGs (R20), five tabs (R7), and a clean remaster of the existing logo as the app icon (R21). What is left of items 1 and 3 is paperwork: `W/content/legal/licenses.ts` still says the source of the pieces is not recorded, so write the origin down there before a store submission.

1. **Piece images: origin and licence.** Not recorded; the repo itself says to replace or document them before launch. Options: (a) prove the source, (b) have an original vector set drawn (recommended: also fixes sharpness on tablets), (c) use an openly licensed set and credit it. The same twelve images are on the web.
2. **Sounds: origin and licence.** Same status, eleven files. Recommended: record or license a new set of eleven short cues.
3. **Move-quality SVGs.** The owner states these icons are his own work, and the repo now says so. The folder's earlier README, changed in commit `4beaedc3` (2026-10-29), said they were extracted from the chess.com website. A reviewer or rights holder could find that history, so the origin should be settled in writing before a store release. The native spec avoids the question by drawing its own badges (§8.7); the web still uses the files.
4. **Tabs.** The web and the boards show six (Home, Play, Train, Learn, Review, Profile). Apple's system bar shows at most five on iPhone before "More", and Material recommends three to five. Recommended: five tabs, with Profile opened from the avatar that is already in the top bar. (critic) Settled that way: `ARCHITECTURE.md` R7.
5. **App icon.** The logo (knight, crossed swords, ring, checkered floor) is a 500×500 raster and too detailed at small sizes. The brand guide says never redraw it. Approve a simplified 3D knight for the icon, or supply the original artwork.
6. **3D art style** (§13.2): approve one test render (`ms-streak-7`) in both themes before the other 51 are made.
7. **Legend portraits:** initials until licensed pictures exist (open item O12-16).

## 17. Not verified

Values were read from source, not measured on a device. Contrast figures are computed for flat backgrounds. Desktop-only styles were left out. Weakness Profile, offline and maintenance strings are referenced by file, not copied here. Font repository URLs and store asset sizes come from general knowledge and should be checked when the assets are fetched.
