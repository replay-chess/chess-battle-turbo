# @repo/native-design

The design system of the ReplayChess apps for iOS (SwiftUI) and Android (Jetpack Compose). One set of sources makes the
design code and the assets of both apps, so they cannot drift apart from each other or from the web.

Read this before you build a screen. The full analysis, with the web source of every value, is
`docs/native/analysis/05-design-system.md`; section numbers below (§) point there. Where a design board and this package
differ, this package is right.

1. [Quick start](#1-quick-start) · 2. [Principles](#2-principles) · 3. [Forbidden](#3-forbidden) · 4. [Colour](#4-colour) ·
5. [Type](#5-type) · 6. [Space, shape, lines, shadows](#6-space-shape-lines-shadows) · 7. [Motion and haptics](#7-motion-and-haptics) ·
8. [Icons](#8-icons) · 9. [3D art](#9-3d-art) · 10. [The board](#10-the-board) · 11. [Game furniture](#11-game-furniture) ·
12. [Components](#12-components) · 13. [Sounds](#13-sounds) · 14. [Voice](#14-voice) · 15. [Accessibility](#15-accessibility) ·
16. [Changing and regenerating](#16-changing-and-regenerating) · 17. [Licences](#17-licences) · 18. [Open points](#18-open-points)

---

## 1. Quick start

```
pnpm --filter @repo/native-design build        # write the generated files into both apps
pnpm --filter @repo/native-design build:check  # fail if they are out of date
pnpm --filter @repo/native-design test
```

**The generated files are in git and must never be edited.** Change `tokens/tokens.json` (or the icon, font, piece, sound or
art sources) and build again.

### iOS

Generated into `apps/ios/Packages/ReplayKit/Sources/RCDesign/`. The target needs the resources in `Package.swift`:

```swift
.target(name: "RCDesign", resources: [.process("Resources")])
```

```swift
import RCDesign

// Once, before the first view:
RCFonts.register()

Text("Your Next Move").rcTextStyle(RCType.title(screenHeight: height)).foregroundStyle(RCColor.text)
RCIcon.offerDraw.view(size: RCSize.iconControlBar)
withAnimation(RCMotion.sheet.animation(reduceMotion: reduce)) { isOpen = true }
Board().sensoryFeedback(RCHaptic.capture.feedback, trigger: captures)
RCPiece(fen: "N")?.image.frame(width: side * RCBoardTokens.pieceScale, height: side * RCBoardTokens.pieceScale)
```

`RCColor` follows the colour scheme and Increase Contrast by itself. For Canvas and widgets use
`RCColor.Values.text.resolve(scheme, contrast:)`.

### Android

Generated into `apps/android/core/designsystem/`. The module needs
`namespace = "tech.playchess.replaychess.core.designsystem"`, because the code uses that module's `R`.

```kotlin
// The app theme, once at the root. Material 3 gets rectangles and no dynamic colour.
CompositionLocalProvider(
    LocalRcColors provides rcColors(dark, highContrast),
    LocalRcTypography provides rcTypography(screenHeightDp),
) { content() }

val c = LocalRcColors.current
Text("Your Next Move", style = LocalRcTypography.current.title, color = c.text)
Icon(painterResource(RcIcon.OfferDraw.res()), contentDescription = null, Modifier.size(RcSize.iconControlBar))
animateDpAsState(target, RcMotion.sheet.spec(reduceMotion))
RcHaptic.Capture.perform(view)
```

Give Material 3's `ColorScheme` only `background`, `surface`, `primary`, `onPrimary` and `error`.

### The API at a glance

| Topic | Swift | Kotlin |
|---|---|---|
| Colour | `RCColor`, `RCColor.Values`, `RCAvatar` | `RcColors`, `LocalRcColors`, `rcColors()`, `RcAvatar` |
| Type | `RCType`, `.rcTextStyle(_:capped:)`, `RCFonts` | `RcTypography`, `LocalRcTypography`, `RcTextRole` |
| Metrics | `RCSpacing`, `RCRadius`, `RCStroke`, `RCOpacity`, `RCSize`, `RCLayer`, `RCShadow`, `.rcShadow(_:)` | `RcSpacing`, `RcRadius`, `RcStroke`, `RcOpacity`, `RcSize`, `RcLayer`, `RcShadows` |
| Motion | `RCMotion`, `RCCurve`, `RCMotionSetting`, `RCHaptic` | `RcMotion`, `RcEasing`, `RcMotionSetting`, `RcHaptic` |
| Board | `RCBoardTokens`, `RCBoardThemeID`, `RCMoveGrade`, `RCEndBadge`, `RCHighlight`, `RCArrowColor` | `RcBoardTokens`, `RcBoardTheme`, `RcMoveGrade`, `RcEndBadge`, `RcHighlight`, `RcArrowColor` |
| Pictures | `RCIcon`, `RCPiece`, `RCArt` | `RcIcon`, `RcPiece`, `RcArt` |
| Sounds | `RCSound` | `RcSound` |

Every token carries its usage note as a doc comment: read it in the editor.

---

## 2. Principles

1. The interface is quiet so the board can be loud: warm paper (light) or pure black (dark), one accent, hairlines, a serif for
   display, a sans for the rest.
2. **Borders, not shadows.** The board is the one object with depth.
3. **Square.** Radius 0 on buttons, cards, sheets, dialogs, inputs, chips, toasts, banners and the board. Round only: dots,
   avatars, move badges, count badges, switch, radio, spinner, sheet grabber.
4. **One accent.** Dark brown in light, white in dark. It fills the primary button and selected states.
5. One primary action per view, at most one text link beside it.
6. **One viewport for board screens.** Board, both player bars, both clocks and the controls are visible without scrolling.
   Only lists scroll, inside their own region.
7. A control bar **or** the tab bar, never both. Game, review, trainer, coach, lesson and onboarding hide the tab bar.
8. Decisions (draw offer, rematch) live in an action bar, never in a toast.
9. Skeletons for loading a screen; spinners only inside a button or beside a line of text.
10. Status is never colour alone: always a symbol or a word too.
11. Explanations live behind an info button, not in paragraphs under titles.

## 3. Forbidden

- Gradients as decoration, gradient text, glass or blur cards, shadows on cards or buttons, rounded cards.
- Coloured buttons other than accent and danger. A second brand colour. Tinting the default board.
- Bold serif. The wide 0.4em eyebrow of the marketing pages.
- Emoji. Exclamation marks. Confetti. Springs, bounce, parallax.
- Page scrolling on a board screen.
- Unicode chess pieces. Mixing piece sets.
- Move grades during a live game.
- A 3D picture inside a button, at 32 or smaller, or during a live game.
- SF Symbols and Material Symbols. The iOS system share glyph is the one exception.
- The iOS glass tab bar, the Material 3 pill, circular ripples, dynamic colour.
- Hex values, font names, sizes or durations typed into a screen. If a value is missing, add a token.

---

## 4. Colour

| Group | Tokens | Rule |
|---|---|---|
| Surfaces | `bg`, `surface`, `surfaceElevated`, `fill`, `hover` | `fill` is the pressed state, the skeleton and info bars |
| Text | `text`, `textSoft`, `textSecondary` | **`textSoft` is the default secondary text** |
| Weak text | `textMuted`, `textDisabled`, `textFaint` | fail 4.5:1: decoration or truly disabled only |
| Lines | `border`, `borderSubtle`, `borderStrong`, `borderInput`, `borderDashed` | only `borderInput` reaches 3:1, so `borderStrong` is never the only sign of a control |
| Accent | `accent`, `onAccent`, `accentPressed`, `accentDisabled` | primary button, selected and on states |
| Status | `good`, `warn`, `bad` with `...Background` and `...Border`; `danger`, `dangerPressed`, `onDanger` | `onStatus` is white in light and black in dark: use it on filled `warn` and `bad` (the low-time clock) |
| Covers | `backdrop`, `scrim`, `scrimModal` | bars over content, sheets, dialogs |
| Meaning | `emerald*`, `green*`, `blue*`, `sky*`, `amber*` | narration, links, the legend's moves, stars. Not for buttons |

- Dark is true black, also behind the status bar and the home indicator.
- With increased contrast, `border` gets stronger and `textSoft` becomes `text`. Both apps do this through the tokens.
- Avatars: `RCAvatar.gradient(seed:)` and `RcAvatar` use the hash of the web, so a player has the same colour everywhere. The
  seed is the player's reference id, or the name when there is none. Initials fail contrast on the gradient, so the name is always
  beside them.

## 5. Type

| Family | Role | Weights in the app |
|---|---|---|
| Instrument Serif | titles, results, prices, wordmark | 400 only, **never bold** |
| Geist | everything else | 400, 500, 600 |
| Geist Mono | clocks, moves, ratings, labels | 400, 500, 700 (the one glyph badge) |

| Style | Size / line | Use |
|---|---|---|
| `title` | 28-44 by screen height | page title. Take it with `RCType.title(screenHeight:)` or `rcTypography(screenHeightDp)` |
| `heading` | 28-32 by screen height | dialog and sheet title |
| `onboardingTitle` 32, `emptyPage` 36, `result` 28 (`resultLarge` 36, `resultCompact` 22) | serif | as named |
| `sectionSerif` 26, `cardSerif` 24, `paywallHead` 22, `price` 40, `priceSummary` 36, `wordmark` 20 | serif | as named |
| `bodyLarge` 17, `input` 16, `body` 15, `ui` 13, `caption` 12 | sans | reading text, from lead to hint |
| `navTitle` 15, `button` 14, `buttonSecondary` 14, `buttonAuth` 15, `uiStrong` 13, `controlLabel` 12, `tabLabel` 11, `tabLabelCurrent` 11 | sans | controls |
| `overline` 11, `tag` 10, `tagMedium` 11 | mono capitals | section labels, tags |
| `clock` 20, `clockCompact` 17, `move` 14, `moveReview` 13, `rating` 12, `axis` 11, `statNumber` 32, `codeInput` 24 | mono | numbers |

- **Capitals come from the style**, never typed into strings: a screen reader would spell them. `rcTextStyle` applies them on iOS;
  on Android check `RcTextRole.uppercase`.
- Digits that change or align are tabular. The styles set it.
- **Scaling.** Every style grows with the system text size. Fixed chrome (tab bar, control bar, player bars, clocks, tags,
  segmented controls) stops at 1.3x: `RCTextStyle.capped`, `RcTextRole.capped`. Lists, settings, coach text, review notes,
  paywall, onboarding and lessons have no limit and scroll. Above 1.3x, iOS shows the large content viewer for bar icons.
- At accessibility sizes on a board screen the move strip drops to one row first, then the status line. Board, clocks and
  controls stay; the board keeps at least `minBoard` (220).
- Bold Text on iOS: sans 400 to 500 and 500 to 600, mono 400 to 500, serif unchanged. The style does it.
- The fonts are static files, not the variable ones: the same named faces on both platforms.
- Names in scripts that Geist lacks fall back to the system font. Instrument Serif has no `½`, `≈` or arrows: set those in mono.

## 6. Space, shape, lines, shadows

- Steps: 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80 (`RCSpacing.s16`, `RcSpacing.s16`). Screen side margin 16. Gap between cards 12.
  Icon to label 8. Between two touch targets 8.
- Radius: `none` everywhere, `moveCell` (4) for move cells, `full` for the round things of principle 3.
- Hairline: 1 pt or dp, **not** one physical pixel, which disappears at 8 % alpha.
- Shadows: `board`, `toast`, `pop` (menus), `dialog`, `modal`, `promotion`. Android: draw a blurred shadow
  (`Modifier.dropShadow` or a cached bitmap), not `elevation`.
- Layers: nav 10, popover 40, dialog and sheet 50, toast 60.

## 7. Motion and haptics

One curve, `rc` = cubic-bezier(.2, .8, .2, 1). Short and still: 150 ms for colours, 200 ms for fades and menus, 240 ms for sheets,
180 ms for a piece. Navigation pushes are the platform's own.

**Reduced motion** (the system setting, or the app setting `system | reduce | full` through `RCMotionSetting`): each token knows
what it becomes: `instant`, `fade` (150 ms), `still` or `hidden`. Board moves jump. The illegal-move shake becomes a 360 ms
inset outline in `bad`. Shimmer is a flat fill. The toast timer bar is hidden. Rings show digits only.

Haptics (`RCHaptic`, `RcHaptic`) obey the system setting and one app switch. Never one per second of the low-time tick, never for
the opponent's move, never in a game you only watch. Check on Android is two taps 60 ms apart. `CONFIRM` and `REJECT` need
Android 11; older versions get a substitute.

## 8. Icons

One set on both platforms: **Lucide 0.546.0**, the version of the web. (Move badges are pictures, not icons: see the board.)
Outline, round caps, one colour, no filled interface icons (the current tab is marked by colour and weight of its label).

Use the **meaning**, not the picture: `RCIcon.offerDraw`, not "equal". `icons/map.json` lists every meaning with its note.

| Weight | Stroke | Where |
|---|---|---|
| `light` | 1.5 | empty states, 18-20 |
| `row` | 1.75 | tab bar and rows, 20 |
| `regular` | 2 | control bar 18, buttons and menus 16 |
| `bold` | 2.5 | inside tags, 10-14 |

An icon ships only the weights it is used in. Asking for another gives its first weight in `map.json`, which is also the default. An icon button always has a label that names
the action. Sign-in buttons use the providers' own marks under their brand rules; those are not in this package.

**Add an icon:** put it in `icons/map.json`, run `icons:import` with a copy of the npm package (see the header of
`scripts/import-icons.ts`), build, and look at it with `pnpm --filter @repo/native-design sheet <folder>`.

### The logo

The owner's logo, a knight in a ring with crossed swords, as vectors: `RCBrand`, `RcBrand`. Never redraw it, stretch it or put it
on a photo. The web's PNG is not used in the apps: its greys disappear on black.

| Mark | Size | Where | Colour |
|---|---|---|---|
| `full` | 48 and larger | launch screen, sign-in, about | its own greys, a light and a dark picture |
| `mono` | 32 and larger | one-colour places such as share pictures | tint with `text` |
| `small` | 14 to 31 | top bar (`brandBar`), rail (`brandRail`) | tint with `text` |
| `glyph` | 12 to 31 | beside a line of text, where the swords are too much | tint with `text` |

The top bar draws it at 15 in a slot of 28: that is how large the web's logo looks, because its picture is half empty. At 15
the foot of the knight lies on whole pixels.

```swift
RCBrand.full.view(size: 96)
RCBrand.small.view(size: RCSize.brandBar).foregroundStyle(RCColor.text)
```

```kotlin
Image(painterResource(RcBrand.Full.res(RcTheme.colors.isDark)), contentDescription = null, Modifier.size(96.dp))
Icon(painterResource(RcBrand.Small.res(RcTheme.colors.isDark)), contentDescription = null, Modifier.size(RcSize.brandBar), tint = RcTheme.colors.text)
```

A bar or a sign-in screen takes the logo together with the name: `RCBrandLockup` in RCDesign, `RcBrandLockup` in `designsystem.shell`.

The build also writes the picture of the launch screens: `LaunchMark` into the iOS app's catalogue and `brand_splash` for
Android. The app icons are made by hand and belong to the app projects.

## 9. 3D art

- **Flat** for anything a thumb uses, and for 32 or smaller. **3D** only for a moment: one picture per screen, 48 or larger, never
  in a button, never during a live game, never beside another 3D picture except in the milestone grid.
- Subject: carved chess objects on a small square plinth. No faces, no text, no money.
- Materials: near-black and ivory, with brass for the one part that matters. Locked goals and an ended membership are plain grey.
- One camera (135 mm, 17° down, objects turned 14 to 30°) and one light rig (soft key from the top left, like the bevel of the board).
- Two variants of each: in the dark theme near-black and ivory change places, so the object always stands out from the page.
- A milestone shows `ms-<kind>` when reached and `ms-<kind>-locked` before; `milestone-locked` is for places that do not know the kind.
- It is decoration: hidden from the screen reader. The title beside it carries the meaning.
- All ids are in the apps since 25 December 2026. Keep the `isAvailable` check (`RCArt`, `RcArt`): a new id has no picture at first.

Ids, sizes and uses are in `art/art.json`; file names in `art/README.md`. App icons and store graphics belong to the app projects.

## 10. The board

**Geometry.** Phone: edge to edge. Tablet: at most 760 in play, 600 in review. At least 220. Snap the squares to whole pixels
with `RCBoardTokens.squareSide(boardWidth:displayScale:)` and centre the rest: no seams. a1 is dark.

**Squares.** Themes `graphite` (default), `walnut`, `sage`, `contrast`. Each square is a gradient from top left to bottom right,
edge to centre to edge, plus an inset bevel. Draw one light and one dark square into a bitmap per theme and size, and tile them.
In the dark app theme the squares (never the pieces, never thumbnails) are drawn at brightness 0.85 when "Dim the board" is on.

**Order, bottom to top** (`RCBoardLayer`, `RcBoardLayer`): squares with their coordinates, last move, highlights, selection, premove,
check glow, rings, drop target, legal moves, pieces, ghost, arrows, badges, promotion picker. Legal move = dot; legal capture = four corner triangles.

**Pieces.** The owner's twelve pictures, the same as on the web (ARCHITECTURE R17); see `pieces/README.md`.

- Draw the picture's **canvas at 85 % of the square** (`pieceScale`), centred. Setting Large: 93 % (`pieceScaleLarge`). MiniBoard: 90 %
  (`pieceScaleMini`). Ghost and promotion picker: 80 % (`ghostScale`, `promotionPieceScale`).
- **No shadow is baked in.** Setting Classic: `whitePieceShadow` (y 2, blur 3, black 0.3) or `blackPieceShadow` (0.5); a dragged piece
  `liftedShadow` (y 6, blur 6, 0.35). Setting Flat and thumbnails: none. The blur is a CSS `drop-shadow` value, a standard deviation:
  SwiftUI's `shadow(radius:)` takes it as it is, Android's blur filters too (`sigma`).
- **Scale down once per board size.** Make one bitmap of each piece at the exact pixel size of the current square, with high-quality
  downsampling from the master, shadow included, and reuse it. Do not let the view scale the master on every frame.
- **Never upscale.** `RCPiece.masterPixels` and `RcPiece.MASTER_PIXELS` say how large the master is. If a board needs more, draw at the
  master's size.
- Android keeps them in `drawable-nodpi`, so the system does not scale them by density. Decode with `inSampleSize` or `ImageDecoder` at the
  target size.

**Badges.** The owner's pictures, the same as on the web (ARCHITECTURE R20). **Do not redraw them.** `RCMoveGrade.image`,
`RCEndBadge.image(onWhiteKing:)`, `RcMoveGrade.badge`, `RcEndBadge.res(onWhiteKing)`. They are full-colour vectors: never tint them.

- Box: 34 % of a square (`badge`) at the top right of the target square, hanging 9 % over the corner (`badgeOffset`), clamped inside the
  board. 16 in the phone strip, 18 in the move list, 22 in the count table. The picture has its own lower edge; add no shadow.
- `interesting` has no picture. Draw it as the web does: a disc in `color` with the `glyph` in white Geist Mono 700 (`badgeGlyphSize`,
  `badgeGlyphTracking`, `badgeEdge`, `badgeInnerEdge`).
- `color` is for graph ticks, text and arrows. It is not the colour of the picture.
- The white symbols reach only 1.7 to 2.8:1 on most discs, so a badge never stands alone: its `label` is in the accessibility text and, in
  lists and tables, written beside it.
- One badge on the board at a time. Never during a live game.

**Input.** Tap-tap or drag after 8 of movement (`dragSlop`). A dragged piece grows by 1.06 and sits half a square above the finger;
a circle of two squares marks the target. A dropped piece lands without a slide. Illegal target: shake, sound, and the reason in the
status line. Exclude the board from the Android back gesture; on iOS defer the horizontal system gestures and switch the back swipe
off in a live game.

**Small boards.** 44 to 120, 56 by default: flat squares (`miniLight`, `miniDark`), no bevel, no coordinates, no piece shadow, pieces at 90 %. Lists never
show the grey board.

## 11. Game furniture

Phone stage, top to bottom: safe area, top bar 44 (Android 48), opponent bar 44, board, own bar 44, strip or status zone (at
least 64), control bar 56, bottom inset. At a stage height of 620 or less: bars 40, clock 17.

- **Player bar:** avatar 32, name 14, rating mono 12 (`1184`, provisional `1184?`, bot `≈1400`), sub-line, clock at the right. The side
  to move has a 2 accent rule on the edge next to the board. Disconnected: 55 % opacity and a countdown ring.
- **Clock:** mono 20, at least 84 wide, padding 4 by 10. `m:ss`; under 10 s `0:09.6`; untimed `–`.

  | State | Fill | Text | Border |
  |---|---|---|---|
  | not started | `surface` | `textSoft` | `borderStrong` |
  | waiting | `surface` | `text` | `borderStrong` |
  | running | `accent` | `onAccent` | `accent` |
  | running, 60 s or less | `warn` | `onStatus` | `warn` |
  | running, 20 s or less | `bad` | `onStatus` | `bad` |
  | stopped at zero | `surface` | `bad` | `bad` at 50 % |

- **Move strip:** the last 8 plies, targets 44 (48), mono 14, current ply filled with the accent; a list button opens the "Moves" sheet.
- **Eval:** phone, a bar of 96 by 8 in the opponent's row; tablet, a vertical bar 14 wide; graph, full width by 72 with a haptic tick per
  ply. Scores always from the viewer's side: `+0.8`, `−1.3`, `M3`.
- **Control bar:** equal columns, icon 18 over a 12 label; pressed `fill`, active accent.
- **Offer bar:** `fill`, top border, one line of text, Decline and Accept, 44 high.
- **Result card:** takes the strip zone, never covers the board: overline, serif title, method, rating line, slots, then a 48 primary and
  a row of 44 controls.

## 12. Components

Neutral controls turn `fill` when pressed, accent controls `accentPressed`, danger `dangerPressed`. Android uses a rectangular
indication in `pressedOverlay`. Sizes in pt/dp; "44 (48)" means iOS (Android).

| Component | Phone dimensions | Look and states |
|---|---|---|
| Button | small 36 (target 44/48), default 44, large 48; text 14, icon 16, gap 8 | primary accent, padding 18, disabled 35 % · secondary surface with `borderStrong`, padding 14 · text underlined · danger · danger outline · loading: a 14 spinner replaces the icon, width held, taps ignored |
| Icon button | 44 (48) square, icon 16-20 | outline, ghost, solid; open or on = accent; a label is mandatory |
| Chip | 44 (48) high, padding 14, text 14 | `borderStrong`; on = accent; a single-choice group never deselects; removable has a 14 X |
| Tag | small mono 10, padding 2 by 6; medium 11, 2 by 8; tinted at least 28 high | neutral, good, warn, bad (45 % border), ink (accent) |
| Count badge | 16 high pill, mono 10 | accent, at most "99+" |
| Tabs | 44 high, text 13, 2 accent underline | the active tab scrolls into view |
| Segmented | 44 (48) high, text 13, dividers | checked = accent |
| Card | padding 14, 16 or 20; header at least 44 with overline and rule | surface with `border`; pressed = `fill` |
| Row, hub | at least 64, icon 20, title 14, subtitle 13, arrow 16 | hairline below, not on the last |
| Row, settings | at least 52, icon 20, value at the right, chevron 14 | groups under overline titles |
| Sheet | radius 0, top border, grabber 36 by 4, at most 90 %, body padding 16 | scrim, drag to dismiss, stops: content, 60 %, 90 %. iOS `presentationCornerRadius(0)`; Android `RectangleShape` |
| Dialog | min(440, screen − 32), padding 24 | for destructive confirms; focus starts on Cancel; otherwise a sheet |
| Toast | above the bottom bar + 8, margin 16, at most 380, at least 48 high, icon 16 | one at a time, accent timer bar, swipe to dismiss. Success and info 3 s, warning and error 8 s, achievement and undo 6 s. During a game: text only |
| Banner | bar at least 44, text 13; note 14, padding 12 by 14 | tinted background, 45 % border, coloured icon, the text stays `text` |
| Field | label 13, gap 6, input 44 (48), auth 48, text 16, hint 12, error 13 with a 14 icon | `borderInput`; focus 2 `text`; invalid = `bad`, plus inset 1; disabled = `fill` |
| Code input | 6 boxes, 52-56 high, gap 8, mono 24 | one real text field underneath, for autofill |
| Composer | grows from 48 to 108, text 16, send button 48 | |
| Slider | target 44 (48), track 4, thumb 20 | haptic per step |
| Switch | track 44 by 26, thumb 18, x 3 to 21; row at least 56 | drawn by us on both platforms |
| Checkbox, radio card | box or ring 18, dot 8; row at least 56 | checked card = accent border plus inset 1 |
| Menu | at least 240 wide, items 44 (48), icon 16 | `pop` shadow; danger item in `bad`; on phones prefer a sheet |
| Info button | 36 drawn, 44 (48) target | opens a small sheet |
| Avatar | 28, 32, 36, 56, 72 circles; initials 12, 14, 15, 24, 28 | image, gradient with serif initials, neutral, ink |
| Progress | 2 or 4 high, stacked 8 | track `border`, fill accent |
| Skeleton | row 56 with a 44 thumb; player bar 48 | `fill` with a shine; the screen reader hears "Loading…" once |
| Spinner | 12 or 14, ring 2 | current colour |
| Empty state | page: three dashed rows of 44 (or one 3D picture), serif 36, body 15 (at most 448 wide), one primary, one link · card: serif 24 | the text for every screen is in §12 |
| Top bar | 44 (48), no line below; root: small logo 15 in a slot of 28 and wordmark; detail: back 20 with the parent's name, title 15 | background `bg` |
| Tab bar | 56 (64) plus inset, top hairline, icon 20 `row`, label 11 | `textSoft`; current `text` and 600; opaque; no pill |
| Sub-navigation | 44 (48), text 13, gap 24, 2 underline | scrolls sideways |
| Plan card | padding 18, gap 10, accent border with a 2 top edge, price serif 40 | the price comes from the store product |
| Onboarding frame | header 44, progress segments 3 high with gap 4, footer with a 48 primary and Skip | |

## 13. Sounds

Eleven cues in fifteen files, our own work; see `sounds/README.md`. Ambient audio: respect the silent switch, mix with music. One cue per
move, priority check > promote > castle > capture > move. Move and capture have three takes: play them in turn. The opponent's moves
play at gain 0.7. People who watch a game hear only the game end.

## 14. Voice

- Confident and plain. The player is "you". The product is **ReplayChess**, one word.
- Verbs first on actions: "Start Review", "Play This Position".
- **Title Case** for buttons, tabs, menu items, page, dialog and empty-state titles. **Sentence case** for descriptions, toasts, banners and
  hints.
- No emoji, no exclamation marks, no "Oops". An error says what happened, what is safe and what to do: "This Review Didn’t Load · Your moves
  and grades are safe. · Try Again".
- Exact chess: `Nxf7`, `O-O`, `+0.8`, `−1.3` (a real minus sign), `M3`. ` · ` joins facts. Curly apostrophes.
- British spelling: Analyse, Colour, Licences.
- Never name the payment provider. Never promise rating gains.

## 15. Accessibility

1. Touch targets 44 pt or 48 dp, 8 between neighbours. The drawn box may be smaller.
2. Text 4.5:1, large text and controls 3:1. The tests hold the tokens to it.
3. Colour is never alone: a result has a word, a badge a symbol, a clock its digits.
4. Test at 200 % text size, with reduced motion, increased contrast and Bold Text.
5. Every icon button names its action, not its picture.
6. Announce politely: the opponent's move in words, toasts, finished coach answers. Announce at once: draw and rematch offers, disconnects,
   30 s and 10 s on your own clock.
7. Order on the game screen: opponent bar, board, own bar, status, controls.
8. A sheet keeps the focus and gives it back to the control that opened it.
9. Each square is an element: "e4, white knight", with "legal move" or "selected". Offer a field to type a move when a screen reader runs.
10. Keyboard and switch control work everywhere, with `focusRing` (on the board `focusInner` and `focusOuter`).

---

## 16. Changing and regenerating

| Folder | What |
|---|---|
| `tokens/tokens.json` | the values, each with a usage note. `src/tokens.ts` checks the shape and refuses duplicates |
| `icons/` | flat SVGs and `map.json` (meaning to file) |
| `brand/` | the logo's SVGs and `brand.json` (use and size of each, size on the launch screens). To change the drawing, change `marks.py` in `~/.config/replay-chess/build/native/assets/app-icon/src` |
| `fonts/` | TTFs, licences and `fonts.json` (exact PostScript names, sources, hashes) |
| `pieces/png/` | the twelve piece masters |
| `sounds/` | the cues with their generator |
| `apps/web/public/board_icons/svg` | the badges, read from the web app so that there is one copy |
| `art/` | `art.json` and, when delivered, the pictures |
| `src/`, `scripts/` | the generator |
| `preview/tokens.css` | the tokens for web pages and previews |

Colours in `tokens.json` are `"#RRGGBB"` or `"#RRGGBB @ 0.62"`. A colour with `web` must equal that variable in
`apps/web/app/globals.css`, in both themes: if the web changes, the test fails until the token follows. A colour without `web` has a
`source` that says where it comes from.

`build` counts what is not delivered yet (`--missing` lists every file) and does not fail for it: `isAvailable` tells the apps
what is there. It deletes generated files that no longer have a source, and touches nothing else in the shared
resource folders.

A change is ready when `build`, `test`, `check-types` and `lint` pass and the generated files are in the same commit.

## 17. Licences

| What | Licence | Credit in the app's licences screen |
|---|---|---|
| Geist, Geist Mono | SIL OFL 1.1 | yes: `Licence-Geist.txt`, `licence_geist` |
| Instrument Serif | SIL OFL 1.1 | yes: `Licence-InstrumentSerif.txt`, `licence_instrument_serif` |
| Lucide | ISC (some icons MIT, from Feather) | yes |
| Pieces, badges, logo | the owner's own images, by the owner's ruling of 2026-12-25 (ARCHITECTURE R13, R17, R20, R21) | see section 18 |
| Sounds | **original work made for ReplayChess**; generator in `sounds/work`, no samples | none needed |

The build copies the three licence texts into both apps. The web still uses its older sound files, whose origin is not
recorded (§16 of the analysis).

## 18. Open points

- Before a store release: `apps/web/content/legal/licenses.ts` still lists the piece images (and the old web sounds) as media whose source is
  not recorded. That entry and the owner's ruling should be made to agree.
- Before iOS 26 there is no exact line height: serif titles of two or more lines are looser there, because the font's own line height is 1.3.
