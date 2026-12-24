# Android foundation: what the builders handed over

Reports of 25 December 2026, unchanged. Where one says "not wired yet", the integrator came later and wins.

## Notes of the orchestrator for the Android teams

- Milestones: most kinds have an empty `key`. A list key must be `kind + ":" + key`; two equal keys crash a LazyColumn.
- Reports: one report sheet for the whole app, drawn by :feature:profile. Every other feature only opens the route. The iOS shape is `AppRoute.report(ReportTarget)` with player, game, tournament, coachAnswer, sharedPosition, mistake, puzzle (apps/ios/.../RCData/Navigation/RouteTypes.swift). The profile team adds the same route to the shared navigation first, commits it on its branch and says so; until then the others write against that shape.
- Online status is always empty on the local server (docs/native/BACKEND.md): check the dot in fixture mode.
- The iOS app is a few hours ahead. Its feature code (native/ios-* branches, later native-apps) is worth reading for structure, copy and states of the same screen; the two apps must feel like siblings.
- The shell team replaces the shell's own toast, dialog, sheet and tab bar with the design system's (:core:designsystem), and gives RcToast a duration per toast, an id (same id replaces) and a queue, as iOS did on native/ios-shared (4654e0f0). It commits that early; the others use the design system's components from the start.
- The profile team adds the report route first, before any screen, and commits it.
- Clerk test sessions cannot be ended by the rig. Sign in as rarely as you can and sign out in the app at the end.
- Edge to edge: check on every screen that nothing sits under the status bar or the navigation bar, and that bars at the bottom reach the edge, with gesture and with three-button navigation.

## Integrator (latest)

The Android base is ready for the eight feature teams: every service is connected in live mode and fixture mode. `apps/android` is uncommitted, for you to commit. Firebase has not been tried for real, and three points further down are only partly proven.

## Proven, by point
1. **App wiring.**
   - All 13 phone tests ran in fixture mode with no failures; one of them, the live sign-out proof, skips without tickets and ran separately.
   - They cover a live scripted socket, the frozen clock, a real engine move, and a toast raised by a socket event.
   - Changing the board theme changes the board at once. With haptics switched off, taps give no feedback.
2. **Fixture pictures.** The debug build uses exactly `packages/native-fixtures/images`.
3. **Local or dev server.** Ticket sign-in works on both. `run-emu.sh` has new options: `-l` for the local server, `-t <letter>` to sign in, and `-k` for a socket script.
4. **Sign-out proof, N then M.**
   - It passes against the local server with the final code. The dev run passed earlier, before my last clock and manifest changes.
   - Nothing of N was found on the phone after sign-out.
   - It first found real leftovers: N's name, email and store token were still readable in the database's log file. That is fixed.
   - Eight fixture scenarios started without a crash.
5. **Sign-out race.**
   - A late answer is no longer written for the old or the new person. The tests fail when I remove the guard.
   - They also found a second bug: a slow answer for the last person held up the next person's sign-in. That is fixed.
6. **Shrunk build.**
   - The staging build played an engine move. All 64-bit libraries are aligned for 16 KB pages.
   - The release APK has no fixtures, ticket hook or secrets, checked by the new `scripts/check-release.sh`.
   - I removed three permissions that nothing uses: foreground service, biometric and fingerprint.
7. **README and gallery.** "Start here" is written, and the gallery bot is now called "Bot".

The final run of all modules had 664 unit tests with no failures and 5 skipped (live-server tests), and lint is clean.

## Build times

| Build | Time |
|---|---|
| Fresh worktree, app and all unit tests, no cache | 3 min 18 s |
| The same with the shared cache | 36 s |
| Repeat with no change | 1 s |
| One feature file changed | 11 s |
| Staging and release together | about 2 to 4 min |

- **Cache:** it did not carry over for the `:core:chess` and `:core:realtime` tests, because their inputs held absolute paths. That is fixed.
- **Daemon:** it is limited to a 3 GB heap and stops after 30 idle minutes.
- **Probe worktree:** it built without any set-up file and is removed.

## Not proven
- **Firebase:** there is no `google-services.json`, so no real token or push was tried. The app runs safely without it.
- **Engine in the release APK:** no screen uses it yet, so the shrinker leaves it out. The proof is from staging, which is shrunk the same way.
- **16 KB pages:** I checked alignment only, not a run on a 16 KB device.
- **Offline sign-out before the saved session is read:** the code exists but has no test.
- **Sound and vibration:** nobody has heard or felt them on a real phone.

## For you to act on
- **Report route:** iOS has `AppRoute.report` since 7e1db118 and Android does not. Add it before the teams start.
- **Clerk sessions:** the rig cannot end them. The older leftovers of N are still open, and my runs added about three more in the development instance.
- **Duplicate components:** the shell still has its own toast, dialog, sheet and tab bar beside the design system's, because `RcToast` has no duration or id.
- **Spec 12, section 2.3:** it should say compileSdk 37.1.
- **`packages/native-design/art/art.json`:** it was changed at 05:02, but not by me.

The emulator is released.

## android:board

### done

- Design system components of 05 §10 in :core:designsystem, custom-drawn and square, no Material look: buttons with loading, links, icon buttons, chips, segmented control, tabs, sub-navigation, tags, count badge, offline chip, cards, rows, stat tiles, fields (text, password, search, code, chat composer), select, stepper, slider, switches, checkboxes, radio and swatch cards, sheets, dialogs, menus, toasts, banners, notes, avatars, spinner and progress bars, skeletons, empty and error states, top bar, tab bar, bottom actions, offer bar, plan and renew cards, onboarding frame, rating chart, eval graph, bar row, countdown ring, stars, grade and result badges.
- Haptics (rcHaptics / LocalRcHaptics) and RcSoundPlayer (SoundPool, the new R13 sounds).
- :core:board: RcBoard with drag and tap moves, premoves with ghosts, promotion picker, legal dots, last move, check glow, coordinates, arrows, grade and result badges, flip, animated and cancellable moves, themes and piece sizes through BoardStyle, one accessibility node per square with move actions, keyboard moves, system gesture exclusion. Also RcBoardPicture, RcMiniBoard and RcPieceImage.
- Board furniture: clock with low-time tones, player bar, move strip and list, control bar, review bar, eval bar, study countdown, game zone, result card, typed move field.
- Pieces are the owner's 12 PNG pictures from packages/native-design (ruling R17) and badges the owner's SVG drawables (R20). Both override the task text, so the pieces-final/vd vector set is not used.
- Pieces are scaled once and kept as bitmaps. The first board after a cold start now shows its pieces at once (scaling fell from 0.7-1.7 s to about 2-20 ms per piece in the debug build).
- Debug gallery with 20 pages, opened with rc_route /dev/gallery or /dev/gallery/<page>. It lives in src/debug only.
- Last round: Compose tests of the whole board including 'nothing is composed while a piece slides or is dragged'; all lint errors fixed; switch thumb now even on all sides (it was 1 dp off, now the same as iOS).

### publicApi

Packages: tech.playchess.replaychess.core.designsystem.{component,chart,theme,haptic,sound,shell,generated} and tech.playchess.replaychess.core.board.{model,game}. M = modifier: Modifier = Modifier.

THEME: RcTheme(dark, motion: RcMotionSetting, highContrast, content); RcTheme.colors / .reduceMotion; RcChromeFontScale{}; LocalRcHaptics: RcHaptics?; rcHaptics(); RcHaptics.perform(RcHaptic); RcSoundPlayer(context){prepare(); play(RcSound, gain); release()}

BASICS: RcText(text: String|AnnotatedString, role: RcTextRole, M, color, textAlign, maxLines, softWrap, onTextLayout); RcIconImage(icon, M, size, weight, tint, description); RcDivider(M, color); Modifier.rcEdges(color, top, bottom, left, right, width); Modifier.rcShadow(shadow, shape); RcOption<T>(value, label, detail, icon, description, enabled); RcAction(label, icon, enabled, loading, onClick)
BUTTONS: RcButton(label, onClick, M, variant{Primary,Secondary,Text,Danger,DangerOutline,Control}, size{Small,Medium,Large}, icon, trailingIcon, enabled, on, loading, loadingLabel, description); RcLink(label, onClick, M, role, color); RcIconButton(icon, label, M, variant{Outline,Ghost,Solid}, small, iconSize, enabled, on, loading, tint, onClick); RcButtonPair(M, first:(Modifier)->Unit, second)
CHOICES: RcChip(label, selected, onClick, M, icon, enabled, description); RcRemovableChip(label, onRemove, M); RcChipGroup(options, selected, onSelect, label, M); RcChipGrid(options, selected, onSelect, label, columns, M); RcSegmented(options, selected, onSelect, label, M, fill, minWidth); RcTabs(tabs, selected, onSelect, M, style: RcTabStyle{Underline,Overline}, gap, sidePadding, line); RcSubNav(items, selected, onSelect, M)
TAGS: RcTone{Neutral,Good,Warn,Bad,Ink}; RcTagStyle{Small,Medium,Tint,Metric}; RcTag(text, M, tone, style, icon); RcCountBadge(count, M); RcOfflineChip(online, M)
CARDS: RcCard(M, padding=16, gap, border, description, onClick, content); RcCardHeader(title, M, line, actions); RcOverline(text, M, color, heading); RcHubRow(title, onClick, M, subtitle, icon, enabled, last, arrow, leading, trailing); RcSettingsRow(title, onClick, M, icon, value, note, chevron, destructive, enabled, last); RcValueRow(label, value, M, last, valueColor); RcPageHeader(title, M, overline, subtitle, padding, info, actions); RcDisclosure(title, expanded, onChange, M, content); RcStatTile(value, label, M, unit, valueColor, description); RcStatGrid(M, tiles: List<Pair<String,String>>)
TOGGLES: RcSwitch(checked, onChange, label, M, enabled); RcSwitchRow(title, checked, onChange, M, note, enabled, last, sidePadding); RcCheckbox(label, checked, onChange, M, note, enabled) and (label, state: ToggleableState, onClick, ...); RcRadioGroup(label, M, content); RcRadioCard(title, selected, onSelect, M, note, enabled, leading, trailing); RcSwatchCard(title, selected, onSelect, M, enabled, preview); RcSquaresSwatch(light, dark, M)
INPUTS (TextFieldState only): RcField(label, M, hint, error, content); RcTextField(state, label, M, placeholder, kind: RcInputKind{Text,Username,Email,Number}, imeAction, error, enabled, readOnly, leading, trailing, inputTransformation, onSubmit); RcPasswordField(state, label, M, newPassword, imeAction, error, enabled, onSubmit); RcSearchField(state, label, M, placeholder, onSearch); RcCodeField(state, label, M, length=6, error, enabled, onComplete); RcComposer(state, label, onSend, M, placeholder, enabled, answering, onStop); RcSelect(options, selected, onSelect, label, M, placeholder, error, enabled); RcStepper(value, onChange, range: IntRange, label, M, step, enabled, valueText); RcSlider(value, onChange, range, label, M, step, ticks: List<RcTick(value,label)>, enabled, valueText, onChangeFinished)
OVERLAYS: RcSheet(onDismiss, M, title, height: RcSheetHeight{Auto,Sixty,Ninety}, scrolls, footer, content); RcSheetFrame(title, onClose, M, ...); RcDialogWindow(dialog: RcDialog, onClose); RcDialogCard(title, text, confirmLabel, onConfirm, M, dismissLabel, onDismiss, destructive, loading); RcMenuItem(label, icon, checked, destructive, enabled, startsGroup, onClick); RcMenu(expanded, onDismiss, items, M, alignEnd); RcMenuCard(items, M, onDismiss); RcInfoButton(title, text, M, label)
MESSAGES: RcToastHost(toast: RcToast?, onClose, M, maxWidth); RcToastCard(toast, M, timeLeft, onClose, maxWidth); RcBanner(text, M, tone: RcBannerTone{Info,Good,Warn,Bad}, icon, actionLabel, onAction, onClose); RcNote(text, M, tone, title, icon, action)
AVATAR/PROGRESS: RcAvatarView(name, M, size, seed, style: RcAvatarStyle{Gradient,Neutral,Ink}, picture); rcInitials(name); RcSpinner(M, size, color, still); RcProgressBar(progress, label, M, height, color); RcStackedBar(parts: List<RcBarPart(value,color)>, description, M, height); RcResultBar(wins, draws, losses, M); RcRouteProgress(M); RcSkeletonRegion(M, label, content); RcSkeleton(M, circle); RcSkeletonText(M, lines); RcSkeletonRow(M); RcSkeletonBoard(M); RcDots(filled, total, description, M)
STATES: RcEmptyState(title, body, M, art, icon, action, link); RcEmptyCard(title, body, M, icon, action, link); RcErrorState(title, body, M, art, icon, action, link); RcArtImage(art, M, size)
BARS: RcTopBar(M, title, background, leading, trailing); RcBackButton(parent, onClick, M); RcAccountButton(name, onClick, M, picture); RcTabItem(value, label, icon, dot, dotLabel); RcTabBar(items, selected, onSelect, M); RcBottomActions(M, insets, maxWidth, content); RcOfferBar(name, text, onDecline, onAccept, M, decline, accept, until, totalMillis=30_000, busy)
MEMBERSHIP/ONBOARDING: RcPlanCard(name, price, period, features, M, note, billing, content); RcFeature(text, M); RcPlanToggle(options, selected, onSelect, M, label); RcPlanTable(rows: List<Pair>, M, whenLabel, whatLabel); RcRenewRow(label, icon, note, onClick); RcRenewCard(title, body, actionLabel, onAction, rows, M, terms, loading); RcStepProgress(step, steps, M); RcOnboardingFrame(label, M, step, steps, onBack, onSignOut, footer, content); RcOnboardingTitle(title, M, body)
CHARTS/RINGS/BADGES: RcRatingChart(points: List<RcRatingPoint(time,rating)>, description, M, height, emptyText); RcEvalGraph(shares: List<Float> 0..100, totalPlies, ticks: List<RcGraphTick(ply,grade)>, onPly, M, currentPly, axis, valueText); RcBarRow(label, value, valueText, M, mark, markText, labelWidth, color); rcSigned(Int); RcRing(share: ()->Float, M, size, color); RcCountdown(until, totalMillis, M, size, color, digits, gap); rcCountdown(seconds); RcStars(stars, M, size, animate); RcGradeBadge(grade, M, size, description); RcEndBadgeView(badge, onWhiteKing, M, size, description)

BOARD: RcBoard(model: BoardModel, M, look: BoardLook{Live,Lesson,Mini}, label, announcement, onEvent: (BoardEvent)->Unit); RcBoardPicture(model, label, M, look); RcMiniBoard(fen, label, M, orientation, lastMove, size); RcPieceImage(piece, size, M, description); BoardTags.BOARD, BoardTags.square("e4"); isDrawablePlacement(fen)
BoardModel(fen, orientation, lastMove, check, premoves, ghosts, highlights: Map<Square,RcHighlight>, rings: Map<Square,Color>, arrows, badges: Map<Square,BoardBadge>, isDimmed, input, transition); BoardModel.ghostsOf(fen, premoves), BoardModel.premoveTargets(fen, side, waiting)
BoardInput: None | Locked(draws) | Move(side, targets: BoardTargets) | Premove(side, targets) — targets from Chess(fen).destinations()
BoardEvent: Move(move) | Premove(move) | PremoveCancelled | Illegal(from,to) | Locked(square) | Selected(square?) | PromotionOpened(move) | PromotionCancelled(square)
BoardArrow(from, to, paint: Paint.Standard|Line(RcArrowColor)|Custom(Color)), BoardArrow(move, paint); BoardBadge.Grade(RcMoveGrade), BoardBadge.End(RcEndBadge); BoardTransition{Normal,Review,None}
BoardStyle(theme, coordinates, showsLastMove, showsLegalMoves, moving, autoQueen, confirmsTaps, largePieces, pieceShadows, slide, dimsInDark); BoardStyle.of(theme, coordinates, lastMove, legalMoves, input, autoQueen, tapConfirm, pieceSize, pieceShadow, pieceAnimation, dimInDark); LocalBoardStyle

GAME: RcClockFace: Idle(millis) | Waiting(millis) | Running(until) | Stopped(millis) | Untimed | Study | Pending; RcClockFace.running(clocks, side, now); RcClock(face, label, M, compact, narrow); LowTimeAlarm().rings(left, isRunning): Boolean
RcPlayer(name, rating, playsAs, picture, seed, style); RcPlayerNote(text, isWarning, pulses); RcPlayerOutcome{Won,Lost,Draw}; RcPlayerAway(until, totalMillis); BoardEdge{Top,Bottom}; RcPlayerBar(player, boardEdge, M, note, outcome, away, isDimmed, isToMove, clock, clockLabel, compact, accessory); RcPlayerBarSkeleton(M, compact)
RcMoveItem(ply, san, grade); RcMoveItem.list(sans, startPly, grades); RcMoveStrip(moves, current, onSelect, M, style: RcMoveStripStyle{Game,Review}, onList); RcMoveList(moves, current, onSelect, M, earlier, mutesEarlier, contentPadding)
RcControl(title, icon, isOn, enabled, loading, spoken, onClick); RcControlBar(controls, M, insets); RcReviewBar(primary: RcAction, M, leading, trailing, insets); RcEvalBar(whiteShare: Float? 0..100, orientation, M, score, style: RcEvalBarStyle{Phone,Tablet})
RcStudyZone(until, note, M, totalMillis, title, button, isReady, waiting, onReady); RcGameZone(title, M, note, until, totalMillis, loading, isWarning, action); RcStatusLine(text, M, isUrgent); RcViewingBar(text, onBack, M, isFlashing)
RcResultOutcome{Victory,Defeat,Draw,Cancelled,Watched}; RcResultCard(outcome, title, M, method, rating, primary, actions, insets, slots); rememberScreenReader(); RcMoveField(fen, onMove, M, enabled)

### gaps

- 120 fps is not proven. CPU time per frame fits in 8.3 ms and nothing recomposes, but the emulator's measured frame times were poor (median about 30 ms, 20-32 % janky) on a debug build and an overloaded machine. It needs a release build on a real 120 Hz phone.
- Preferences do not reach the board or component haptics in the app yet: nothing in the app provides LocalBoardStyle or LocalRcHaptics. Until then every board uses the default style, and components vibrate even when the person turned haptics off. I left MainActivity alone because it is outside my folders; the change is in notesForOthers.
- TalkBack itself was never switched on. The square nodes, labels, states and actions are checked through Compose semantics tests and uiautomator only.
- Haptics were not felt and sounds were not heard on a real device.
- No screenshot golden tests (roborazzi) for these components; the visual checks were done by eye.
- Tablet screenshots cover only part of the gallery; type, buttons, choices, tags, inputs, toggles, overlays, messages, charts, membership, board-themes and mini-boards were not viewed at tablet size.
- Empty and error states show ghost rows or an icon because the 3D art was not there yet when I built them.

### notesForOthers

- App owner, please wire this in MainActivity around AppShell (not compiled or tested by me): CompositionLocalProvider(LocalRcHaptics provides RcHaptics { if (prefs.sound.haptics) it.perform(view) }, LocalBoardStyle provides BoardStyle.of(theme = board.theme.key, coordinates = board.coords.key, lastMove = board.lastMove, legalMoves = board.legalMoves, input = board.input.key, autoQueen = board.autoQueen, tapConfirm = board.tapConfirm, pieceSize = pieces.size.key, pieceShadow = pieces.shadow.key, pieceAnimation = pieces.animation.key, dimInDark = appearance.dimBoardInDark)). ShellViewModel's state only carries `appearance` today, so it also needs board, pieces and sound.haptics.
- File I changed outside my folders: apps/android/app/src/debug/.../launch/DebugLaunchHook.kt (debug only), which opens GalleryActivity for /dev/gallery routes. I also added core-ktx to core/board/build.gradle.kts.
- Game layer: the board plays the Select, IllegalMove, Premove and ArrowStart haptics itself. You play MoveLanded, Capture and Check haptics and all sounds. Board orientation, the premove limit (0, 1 or 3) and the material difference setting are also yours; BoardStyle does not hold them.
- On BoardEvent.Move set the new fen at once. If the position does not change, the piece slides back.
- Every `until` (clock, countdown, study zone, offer bar, player away) is SystemClock.elapsedRealtime(), not wall time. RcClockFace.running(clocks, side, now) converts.
- Eval shares are 0..100 from White's side, not 0..1. Check a fen from outside with isDrawablePlacement(fen).
- RcMoveList scrolls by itself: put it in RcSheet(title = "Moves", height = RcSheetHeight.Sixty, scrolls = false). RcCardHeader goes first in an RcCard(padding = 0.dp).
- Control, review, result and bottom action bars take `insets`; pass false where the shell already pads. The player bar and review bar heights are minimums and grow with large text.
- Text fields take TextFieldState only, because the value-based BasicTextField is deprecated and fails our build. RcOnboardingTitle's `body` is now after `modifier`: use body = "...".
- Screenshot and UI tests: wrap the board in CompositionLocalProvider(LocalInspectionMode provides true) to have the pieces in the first frame.
- Differences from iOS: a piece under a premove ghost is hidden, move numbers are written '6.', the move list has no row rules, control and review bars sit on the page background, RcPlayer has `playsAs`, and the rating chart sorts its points by time.
- The shell still draws its own toast, dialog, sheet and tab bar; it can move to RcToastHost, RcDialogWindow, RcSheet and RcTabBar.
- Prices appear only in the debug gallery; RcPlanCard takes price strings from the store (R28/R29).

## android:data

### done

- Client (OkHttp, own typed client, no Retrofit). It adds the bearer token per request, x-rc-client, x-request-id and idempotency keys. It sends no cookies and no Origin. ETag cache is keyed by account; one refresh and retry after a 401; retry policy; error envelope plus legacy string errors; redirects never carry the token. Work saved for one account cannot be sent with another account's token.
- All consumer DTOs and endpoint definitions of 01 plus the new ones of 08 to 11. EndpointContractTest compares requests, bodies and answers with docs/api/openapi.json. Unknown enum values become Unknown, unknown fields are ignored, and a broken row in a list is dropped.
- CoachStream over SSE: typed events, a second attempt when no headers arrive, and the retract, fallback, error and cut-off cases.
- Session and auth: SessionStore, AuthProvider interface with ClerkAuthProvider, and sign-out in the order of 02 section 10.1.
- Data on the phone: PreferencesStore with patch-only writes that survive being offline, answers cached per account, and a durable outbox for training, lessons and drills with a WorkManager flush.
- Consent store and an analytics gate that lets nothing through before the person allows it. SystemStatus gives the notice, update required and online. Push token registration and click reporting.
- Path to AppRoute: the existing RouteParser tests pass. New WebPagesTest walks every page.tsx of the web app and every entry of APP_LINK_PATHS, so a new web page fails the test until it is sorted.
- Fixture mode, debug builds only: reads packages/native-fixtures as assets, with matching, echo (one or several), polling and SSE. Each start uses its own empty storage. I added a scenario name `offline`: a member who used the app yesterday and has no network now.
- Shared files changed outside core/data: app AppModule.kt (Analytics binding became AnalyticsSink), Feedback.kt (NoAnalytics removed), new PostHogSink.kt, app/build.gradle.kts (posthog dependency, POSTHOG_KEY and POSTHOG_HOST, empty by default), DebugLaunchHook.kt (rc_socket, rc_ticket), README.md, new scripts/live-check.mjs.
- Found on the emulator and fixed: a debug build started without a scenario crashed, because the fixture world was created eagerly.

### publicApi

Package tech.playchess.replaychess.core.data. Everything is bound with Hilt; inject the interface or use LocalAppServices.current.

api.ApiClient { suspend send(ApiRequest<T>): ApiResponse<T>; stream(request): Flow<ServerEvent>; suspend cached(request): ApiResponse<T>?; suspend upload(url, headers, bytes); suspend clearCache() } throws only ApiException(error: ApiError{code,message,status,fields,details,retryAfterSeconds,requestId,reason,detail(name),isConnectionProblem}).
ApiRequest.copy(keep=true) keeps the answer for cached(). ApiResponse{data,status,nextCursor,total,meta,replayed,savedAt}; answer.metaAs<M>(); newIdempotencyKey().

Endpoints (each returns ApiRequest<...>):
SystemApi: info, health, socketToken, returnTarget(path)
MeApi: me, home, badges, preferences, savePreferences(patch, baseVersion), saveOnboarding(change), consent, saveConsent(choice)
LinkedAccountsApi: list, lookupChessCom(username), preview(provider, username?), linkChessCom(username, context, key), linkLichess(exchange, key), sync(provider), change(provider, change), unlink(provider, deleteGames), imports, retryImport(ref)
PlayApi: hub, legendResume(slug), createGame(game, key), game(ref), checkpoint(ref, state), complete(ref, end), gamePgn(ref), createChallenge(challenge, key), challenge/acceptChallenge/declineChallenge/cancelChallenge(code), sharePosition(position, key), sharedPosition/unsharePosition(code), practiceFromGame(gameRef, ply), practiceFromPosition(positionRef), practiceFromFen(fen)
GamesApi: mine(filter, cursor, select, limit), reviewBatch(refs, key), pgnOf(refs), pgnOfAll
ReviewApi: review, status, analyse(ref, reason), retry, saveProgress(ref, progress), keepMoment(ref, ply, inBank), finish, complete, pgn, legend(ref, withExplanation), computeLegend, share(ref, share, key), shared(code), showUsername(code, show), unshare(code)
TrainApi: today, bank(view, filter), bankNext(cursor, view, filter), themes, createSession(session, key), session(ref), summary(ref), extend(ref, after), end(ref, reason), attempts(list), skip(cardRef, sessionRef), removeCard(cardRef), prefs, savePrefs(change), weakness, recomputeWeakness(scope), weaknessSeen(version)
CoachApi: gameContext(gameRef, ply?, explain), generalContext, suggestions, messages(threadRef, before, limit), message(ref), hint(question), rate(ref, feedback), stop(ref)
LearnApi: lesson(slug), progress, progressOf(legendSlug), saveEvents(slug, events), saveDrill(slug, result)
CatalogApi: legends, legend(slug), lessons, openings(search, family, cursor, version), opening(slug), openingIndex(family), positions(collection, theme, search, cursor, limit, version), position(slug)
TournamentsApi: list(tab, cursor, limit), mine, tournament(slug), participants(slug, search, cursor, limit), standings(slug, afterRank, limit, minVersion), myState(slug), join(slug, inviteCode), leave, start, end, results, myResults(slug), invite(code, inviter)
PlayersApi: search(query, limit), profile, viewer, ratingHistory(username, pool), stats(username, pool), milestones, games(username, ...), blocks(cursor, limit), block, unblock(username)
ProfileApi: overview, ratingHistory(pool), stats(pool), milestones, profile, saveProfile(change), avatarUpload(contentType, bytes), usernameAvailable(username), changeUsername(username)
AccountApi: registerPush(device), removePush(deviceId), pushClicked(id, signature), pushDevices, testPush(id), removePushDevice(id), export, requestExport, exportFile, deletionPreview, delete(confirm)
BillingApi: membership, details, invoice(paymentId), refresh, applyGooglePurchase(purchase), cancel(request), resume(what), pause(key), keepYearly
SupportApi: help, legal(page), contact(message, key), search/publicSearch(query, kinds, limit), report(report, key)

api.CoachStream { ask(CoachQuestion): Flow<CoachEvent>; retry(coachMessageRef): Flow<CoachEvent> }; CoachEvent = Started | Working | Sentence | Annotated | Retracted | FellBack | Quota | Finished | Failed

service.SessionStore { state: StateFlow<SessionState>; suspend refresh(); suspend signOut() }; SessionState = Loading | SignedOut | Connecting(userId, error?) | SignedIn(me, stale); SessionState.me, .entitlement
service.AuthTokens.token(forceRefresh); fun interface SignOutStep { suspend fun onSignOut() } bound @Binds @IntoSet
auth.AuthProvider { user: StateFlow<AuthUser>; token(forceRefresh); signOut(); retry() }; AuthUser = Loading(lastId?) | None | Known(id); AuthUser.accountId
service.PreferencesStore { preferences, sync, device: StateFlow; update { it.copy(...) }; updateDevice { }; suspend refresh(); suspend flush() }; DevicePreferences.planDeclinedBy: List<user.ref>
service.Outbox { waiting: StateFlow<Int>; results: Flow<OutboxResult>; entries(stream); add(entry); flush(timeoutMillis): Boolean; clear() }; TrainingOutbox.entry(Attempt), .attemptOf(entry); LessonOutbox.entry(slug, runId, event, at, from); DrillOutbox.entry(openingSlug, DrillResult); OutboxResult = Training | Lesson | Drill | Refused | NeedsMembership
service.ConsentStore { analyticsAllowed: Flow<Boolean?>; choose(analytics, method) }; Analytics { track, screen, identify, reset }; AnalyticsSink (only :app implements it)
service.SystemStatus { notice; updateRequired: StateFlow<UpdateRequired?>; online: StateFlow<Boolean>; suspend refresh() }
AppServices additions: consent, system. LaunchOptions { fixtures, socketScript, frozenNow: Long? }. di.@AppScope CoroutineScope.
route.RouteParser(origin).parse(link): LinkTarget? (Screen(route) | SitePage(url) | External(url)); AppRoute.webPath

Debug source set only: fixture.FixtureFiles(context).scenario(name)?.{name, session, sockets, json(folder, file)}; auth.TicketSignIn.start(ticket).
Launch extras: rc_fixtures (a scenario or `offline`), rc_socket, rc_route, rc_ticket.
Script: apps/android/scripts/live-check.mjs [A-P] [--phone | --app [web path]] with RC_E2E_ENV_FILE and ANDROID_SERIAL.

### gaps

- The 13 endpoints that dev does not have yet were checked only against the contract and the fixtures, never against a real server. Run live-check.mjs again after the backend is deployed.
- `:app:lintDebug` failed in its last run. The two findings in core/data are fixed (:core:data:lintDebug passes now). Five were left in other modules: core/board BoardBitmaps.kt lines 125, 138, 142; core/designsystem Onboarding.kt line 97 and Toggles.kt line 248. I did not run it again after that.
- Not tested on a device: the outbox flush through WorkManager, the coach stream against the real server, and push registration. All three have JVM tests only.
- PostHogSink compiles, but it has never sent an event because no key is set. There is no Sentry on Android yet.
- `/r/{code}` (shared review) opens as a web page: AppRoute has no screen for it (P2 in 00-index). The endpoint is there as ReviewApi.shared.
- There are no pictures for `fixture://images/<name>` anywhere, so fixture mode shows initials and placeholders.
- Cold start time was not measured in a useful way: the Mac had a load average of 80 to 285, and starts took between 3 and 15 s in the debug build.
- Hedged reads (optional in 01 section 9) are left out.
- Left on the dev side: member P's preferences version went up with every run (the value is restored), and one Clerk session of member P from the `--app` start is still active on the development instance.

### notesForOthers

- Realtime: bind a SignOutStep with @Binds @IntoSet to close the socket. App: do the same to empty the Coil cache.
- Feature screens: show api.cached(request) first, then send(request). Requests for offline screens already have keep = true (me, home, play hub, train today, bank, themes, session, lesson, lesson progress).
- Suggested ages before asking again (01 section 9): me, preferences, membership and notice 5 min; home and train today 30 s; badges, bank, games, accounts and coach context 60 s; challenge 10 s.
- Offline banner: AppServices.system.online. Update screen: system.updateRequired. Maintenance screen: system.notice with closesApp.
- Someone in :app still has to hand the Firebase token to PushTokenSink.onToken.
- To test a feature against dev: install the debug app, then `RC_E2E_ENV_FILE=<main checkout>/apps/web/.env.test ANDROID_SERIAL=<lease> node scripts/live-check.mjs P --app /your/path`. It opens the app signed in. Uninstall the app before you release the emulator, because the session stays on it.
- Coach judgements (plyView.explain.judgement) come in capitals from the server while the contract comment shows small letters. Android reads both; iOS should check that it does too.
- FixtureWorld and similar debug-only bindings must be injected as Optional<Lazy<T>> or Optional<Provider<T>>. A plain Optional<T> creates them in every debug start.
- One cleanup command (removing my own marker files in the scratch folder android-data) was refused by the safety check. I worked without it, and the files are still there.
- Nothing is committed.

## android:realtime

### done

- All of :core:realtime is written in apps/android/core/realtime (package tech.playchess.replaychess.core.realtime, 5,803 lines of main code, no TODOs)
- Engine.IO v4 / Socket.IO v5 client over OkHttp WebSocket: SocketPacket, OkHttpSocketTransport
- Connection manager: token fetch and refresh rules, holds, back-off, network change, foreground and background rules (ProcessLifecycleOwner, ConnectivityManager), sign-out, upgrade_required. It is bound to the Realtime interface of :core:data
- Server clock (MonotonicServerClock), bound to ServerClock
- Ports of reducer.ts and viewState.ts with LiveGame. The 50 golden transcripts are JVM tests and all pass
- Queue machine with the bot fallback and all queue wording; arena reducer, pairing, arena room, standings and participant deltas
- User events, resync, toasts (challenge toasts included), Presence, RunningGames
- Scripted server for fixture mode, debug builds only. All 10 socket scripts of packages/native-fixtures are played by tests through the real LiveGame, queue and arena classes
- Check against the real dev server with E2E members N, L, O and P: welcome, clock:ping ack, token renewal, presence:watch ack (ok, but with no states, see gaps), clean disconnect, connecting again; a whole friend game with one reconnect; a queue match
- Phone test (androidTest) run on a leased Android 37 emulator: plays the checkmate script from the package, goes to the background, reaches the real server over TLS

### publicApi

// Package tech.playchess.replaychess.core.realtime.*  Hilt binds Realtime and ServerClock (interfaces of :core:data).
@Singleton class LiveGames { fun open(detail: GameDetail): LiveGame }
class LiveGame : AutoCloseable { val ref; val game: StateFlow<ClientGame>; val result: StateFlow<GameEvent.Result?>; val signals: Flow<GameSignal> /* one collector */;
  move(uci); illegalMove(from,to); premove(uci); cancelPremove(); ready(); abort(); resign(); offerDraw(); answerDraw(accept); offerRematch(); answerRematch(accept); cancelRematch(); view(ply: Int?); select(square: String?); cancelPromotion(); showResign(open); clearToast(); suspend reload(): Boolean; close() }
// for the screen: game.viewState(serverClock.nowMillis()): GameViewState
sealed interface GameSignal { OpenGame(ref); NotFound; NotMember; Ended; Rated(ratings: Sides<RatingChange>) }
@Singleton class RunningGames { suspend fun load(): List<LiveGameCard>? }  // cached 15 s; null = could not ask. LiveGameCard(ref, mode, timeClass, tcLabel, white: Player(name, rating), black, ply, spectators, startedAt; moveNumber)
@Singleton class HandledHere { fun challenge(code): AutoCloseable; fun arena(slug): AutoCloseable }
@Singleton class OnlineQueue { fun search(search: QueueSearch, rating: Int, position: String? = null): QueueSession }
QueueSearch(clock: ClockPreset, start: OnlineStart = Legend, color: ColorChoice = Random)  // also a constructor from AppRoute.Queue
class QueueSession : AutoCloseable { search; model: StateFlow<QueueModel>; signals: Flow<QueueSignal>; cancel(); retry(); playBot(); botGameFailed(detail: String?, retryAt: Long? = null); goToBoard(); close() }
sealed interface QueueSignal { OpenGame(ref); Left; NotMember; CreateBotGame(game: NewGame) }
QueueModel(state, join, since, widened, held, match: Match(event: QueueMatch, offset, receivedAt; remaining(now), total), error, searchedMillis, restarting, attempt, cancelledFrom; heldSeconds(now), pool(search)); Join.elapsed(now); object QueueCopy  // all words of the queue screen
@Singleton class Arenas { fun pairing(slug): Flow<ArenaPairing>; pairingNow(slug); val pairings: StateFlow<Map<String, ArenaPairing>>; fun open(slug, myRef: String?, strip: Boolean = false): ArenaRoom; suspend fun findMatch(slug): FindResult; cancelSearch(slug); openedGame(slug, gameRef); gameEnded(slug); dismissBanner(slug) }
FindResult { Searching; Refused(code, reason, gameRef, retryAfterMillis) }
ArenaPairing(state: PairingState{Idle,Searching,Matched,InGame}, since, pending, gameRef, color, opponent, positionLabel, opensAt, banner: SearchEnd?{Ended,Cancelled,Removed,Moved,Maintenance,LeftApp}); countdown(now); opensNow(now, visible)
class ArenaRoom : AutoCloseable { slug; live: StateFlow<ArenaLive>; events: Flow<ArenaEvent> /* one collector */; setVisible(Boolean); close() }
ArenaLive(topBoard, isKnown, liveGames, justJoined: Map<ref, serverTime> (6000 ms), delayedTo)
ArenaEvent { PlayerJoined, PlayerLeft, Started, Updated, StandingsDelta, GameStarted, GameEnded, EndingSoon, Ended, Cancelled, Connected(standingsVersion), Unknown, OpenGame(gameRef) }
fun Standings?.after(StandingsDelta): StandingsUpdate{Ignore, Refetch(minVersion), Apply(standings)}; fun MyTournament.after(StandingsDelta|PlayerJoined, myRef); fun MyTournament.after(PlayerLeft, myRef, before: List<Participant>); fun List<Participant>.after(PlayerJoined|PlayerLeft); fun shiftRank(myRank, myRef, changed)
@Singleton class UserEvents { events: SharedFlow<UserEvent>; toasts: SharedFlow<UserToast>; resync: SharedFlow<Unit>; inline fun <reified T : UserEvent> of(): Flow<T> }  // creating it keeps the socket connected app-wide
UserEvent { AnalysisQueued/Progress/Writing/Done/Failed/Batch, CompareReady, ReviewTextReady, GamesChanged, ImportProgress/Finished/Failed, EntitlementChanged, PreferencesUpdated, ProfileUpdated, BlocksChanged, ExportReady, MilestoneAwarded, BankDueChanged, MistakesAdded, WeaknessProgressed, WeaknessReady, ChallengeAccepted/Declined/Invited }
UserToast(id, text, kind: Kind{Info,Success,Achievement}, action: Action(label, route: AppRoute)?, millis: Long?)
@Singleton class Presence { fun watch(userRef, ticket: suspend () -> String?): Flow<PlayerPresence?> }  // null = not known. PlayerPresence(userRef, online, activity: Activity(kind, gameRef, label, spectatable)?)
object SocketErrorCode  // the server's error codes
Launch options (debug builds): LaunchOptions.fixtures, LaunchOptions.socketScript (extra rc_socket)

### gaps

- Presence with real states is NOT proven against the real server. presence:watch answers ok:true with an empty list for target O, for watchers P, L and N. A minimal separate WebSocket client gets the same answer, so it is not this client. The profile is public, the pair is not blocked, the ticket was fresh (about 595 s left). It was signed by the local build on port 3100, because the deployed dev site answers 404 for /api/players/{username}/me (its flag account-v3 is off). The cause is not known: one candidate is the server's database check failing closed ('presence gate read failed' in the socket log; the grants are in packages/db/scripts/roles/socket.p10.sql). I did not look at the server's log or the database. Online and offline states are covered only by tests with a fake server
- LiveServerTest passes when the presence list is empty: it only prints 'presence:watch answered with 0 states'. Read that line, do not take the green test as proof of presence
- The CI integration test of 03 section 21.4 is not made. LiveServerTest is opt-in and runs from this Mac only
- deriveViewState: 133 of 134 recorded calls; the last one is 'the bot game is open in another tab', which does not exist on a phone
- On the emulator the switch between two networks and a long time in the background during a running game were not tried; both are covered by JVM tests only
- In a fixture scenario with a refused token the two-minute recovery never ends, because the fixture clock stands still
- Wording of arena and game screens (03 sections 14, 17.4, 17.5) is not in this module, only the queue's words are

### notesForOthers

- Shell/app owner: inject UserEvents once and show its toasts (same id replaces the older one). That also keeps the socket connected app-wide, which BackgroundWork of :core:data needs for its events. The 60 s challenge invite needs a duration (UserToast.millis) that RcToast did not have when I looked
- Challenge share screen: hold HandledHere.challenge(code) while it is open, so the accepted toast does not appear there as well
- Arena screen: call ArenaRoom.setVisible(false) while something covers it. SearchEnd.LeftApp needs words, for example 'You left the app, so this search stopped.'
- Play and arena features: check services.system (maintenance notice) before starting a search; system:notice is handled by :core:data and is not a UserEvent
- Badges in home and train must react to BankDueChanged, MistakesAdded and WeaknessReady themselves
- LiveGame.signals, QueueSession.signals and ArenaRoom.events allow one collector each. Bot games are not a LiveGame. Clock texts are in :core:chess (ClockText, ClockTone)
- All times given to the models are server time: use ServerClock.nowMillis(), not the phone's clock
- Fixture mode: a script starts when its screen sends the first command, or with the launch extra rc_socket <name>. review-progress starts 2 s after connecting. The clock stands still at 2026-12-24T18:30:00Z until a script with events starts
- Backend owner: please look at why the dev socket server returns no presence states (see gaps), and note that account-v3 is off on the deployed dev site, so profile and presence tickets work only through the local build
- Real-server test: RC_RIG=<repo>/scripts/native/rig/rig RC_SITE=http://localhost:3100 ./gradlew :core:realtime:testDebugUnitTest --tests '*LiveServerTest' --rerun -i, then read the lines that start with 'live: '. It uses members N, L, O and P
- My runs left several finished games of N and L on dev, and one rated loss changed N's bullet rating by -162
- App owner: the merged release manifest contains FOREGROUND_SERVICE and SystemForegroundService. They come from WorkManager, not from this module; remove them with tools:node="remove" if the app does not use them
- The vectors are recorded again with: farm run heavy -- node vectors/record.mjs, in apps/android/core/realtime. Needed when the web reducers change

## android:chess

### done

- apps/android/core/chess holds the pure Kotlin port, package root tech.playchess.replaychess.core.chess. rules = ChessRules and Tactics, clock = GameClock, bot = BotEngine, Ladder, Hints and BotPlayer, game = LocalGame, BotJournal and Adjudication, pgn = Pgn.
- Also in :core:chess: rating = Glicko-2 and the puzzle rating preview, train = Trainer, 'Again' re-queue and opening drills, lesson = lesson player with stars, last sentence, autoplay clock and server signals, practice = practice game, texts and coach hint template, review = codecs, win percent, reasons, graph, move list, delta merge, key moments and state texts.
- apps/android/core/engine: CMake links packages/native-engine (rc_engine), JNI bridge rc_jni.c, EngineLibrary, ChalWorker (own thread for each engine) and NativeEngineHost, bound with Hilt as @Singleton EngineHost.
- NativeEngineHost rules covered by a JVM test with a fake engine: 8 s start limit then Failed and a new try with the next call; stop at the time limit, repeated every 20 ms until the engine answers; an engine silent for 5 s after a stop is thrown away; one call at a time; cancelling the coroutine stops the search; hash cleared for another game; freed 60 s after the last hold, or after a search without a hold. The 16 MB hash and the start FEN plus full move list are set in the code.
- Golden vectors and fixtures of 04 section 12 pass as JVM tests: 04-chess-vectors.json, perft, the 14 PGN rule games, and every fixture puzzle through 'prepare'. The web unit tests named in section 10 are ported for the parts that a client needs.
- Extra golden files made from the web's own code by apps/android/core/chess/golden/make-golden.mts and make-fixtures.mts: 96 random games, 120 random trainer runs, 80 random lesson runs, all 8 review fixture states, and hints and reasons for puzzle positions. The Kotlin answers are equal to the web's.
- Instrumented test EngineOnDeviceTest ran on a leased farm emulator: version equals the ladder's engine, bench signature and node count, perft, mates, MultiPV, errors, time limit, stop, cancel, hold, and 24 plies of self-play on each of the 10 rungs.

### publicApi

Package root P = tech.playchess.replaychess.core.chess. Unless said otherwise, types are immutable and functions return the next state, or the same object when an action has no meaning.

P.rules: Side{WHITE,BLACK; letter,wire,label,opposite; ofWire,ofPly(absolutePly from 0)}, PieceKind{letter,label,value}, Piece, Square(index; a8=0; name,file,rank; of,parse,at,all), UciMove{parse,uci}, Move, INITIAL_FEN, Fen{errorIn,isValid,sideToMove,startPlyOf,epdOf,placement}, FenException, Chess(fen) MUTABLE {turn,fen,isCheck,legalMoves(from?),legalUciMoves(),destinations(from)/destinations(),play(uci|UciMove),playSan,undo,attackers,perft}, Chess.detectEnd(): GameEnd?, EndMethod, GameEnd(method,winner), flagOutcome(fen,flagged), GameLine{start,replay,replaySan,play,playSan,takeBack(n),prefix(n),fens(),ucis,sans,ply,startPly,fen,turn,end,lastMove,checkSquare}, PlayedMove(move,fen,checkSquare){of(fen,uci),line(fen,ucis)}, Premoves, IllegalMove, isPromotionMove, Material, TimeControl, RatingPool, Descriptions, Tactics{exchange,exchangeGain(fen,uci),isUndefended,forkTargets,pins}
P.clock: Clocks, MoveClock, ClockText, ClockTone
P.engine: EngineHost{state:StateFlow<EngineState>; hold():AutoCloseable; suspend newGame(); suspend search(EngineRequest):List<EngineLine>; stop()}, EngineRequest(startFen,moves,nodes?=null,timeLimitMillis=3000,lines=1,game="") - `game` is new, EngineLine(uci,mateIn?,centipawns,depth), EngineState{Idle,Starting,Ready,Failed}, EngineException
P.bot: Ladder{native,engine,rows,rung(elo),defaultElo(rating)}, LadderRung, Weakening, BotEngine{chooseMove(ref,ply,fen,weaken,lines),score,allowsMateInOne,practiceSeed(source)}, BotPlayer(engine,seed,ladder=Ladder.native){suspend move(line,elo):String; suspend bestMove(line):String?; suspend evaluate(line):Int?; companion firstLegalMove(line)}, BotManners{thinkDelayMillis(random,legalMoves,remainingMillis?),drawAnswerDelayMillis,acceptsDraw,canOfferDraw}, Hints{view(level,fen,bestUci),nextLevel(progress,fen),positionKey,SEARCH_MILLIS,ARROW_COLOR}, HintView(level,text,arrow), HintArrow, HintProgress, HintCache
P.game: LocalGameStart, LocalGame{start,resume,playHuman,playBot,endStudy,nextTickAt,tick,hide,show,resign,abort,offerDraw,answerDraw,undo,hintShown,journal,completeBody,checkpointBody}, LocalOutcome{Done,Refused}, Refusal, LocalPhase, GameResult, BotJournal{encode}, CompleteBody, CheckpointBody, Assists, Adjudication(...).verdict(), MoveText{numbered,tookBack}
P.pgn: PgnGame, Pgn{event,write,resultToken,termination,clockComment,moveTokens}
P.rating: GlickoState, GlickoResult, GlickoConfig.PUZZLE, Glicko2.update(state,results,config), PuzzleRatingPreview.of(state,puzzleRating,score){shown,delta}
P.train: TrainGrade, Requeue{afterAgain}, Exercise, PreparedExercise.of(exercise), ExerciseRun, ExerciseEvent{Play,Hint,Retry,ShowSolution,Tick}, ExerciseView, TrainRun{start,after,result,graded,skipped,extending,extended,extendFailed,withServerRating,ended; current,upcoming,view,progress,extendAfter}, OpeningLine{build,replaySans,replayUcis,sansOf,ideaAfter}, DrillRun, DrillVerdict, DrillScore
P.lesson: LessonScript(legend,side,startPly,endPly,startFen,steps:List<Step(ply from 1,san,uci,fen,narration?,checkpoint?)>,intro,outro,contentVersion), LessonScript.Checkpoint(prompt,hint,correctText,badge,alsoAccept UCI), LessonResume(ply?,results){of(isInProgress,isCompleted,lastPly,contentVersion,results,script)}, LessonRun{start(script,runId,now,resume?,speed), play(),pause(),tick(now),next(now),previous(),move(uci,now),hint(),show(now),toggleStory(),closeStory(),withSpeed(s),restart(runId,now),restoreHints(plies),unsent(lastSent,max=20); view,signals,counts,results,hintedPlies,phase}, LessonSignal{Start,Checkpoint,Position,Complete}, CheckpointOutcome{wire}, LessonCounts{stars}, LessonText{summary(results,script),move,possessive}, LessonSpeed, LessonPhase, LessonView, suspend autoplay(runs:Flow<LessonRun>,now,tick)
P.practice: PracticeGame{start(startFen,human)?,restore(saved,startFen,human)?,play(uci)?,takeBack(),canTakeBack,reset(),save():String?,end,resultText,labels,isHumanTurn,isEngineTurn,isEngineFirst,line}, PracticeText{intro(elo,game),ready(side),hint(level,fen,bestUci,coachText?):HintView?,STARTING,FAILED,THINKING,VIEWING,OFFLINE}, CoachHint{text(fen,bestUci,level)?,cacheKey}
P.review: MoveGrade{code,letter,key,label; ofCode,ofKey,ofLetter,decode(j),encode}, StoredEval(code){isValid,mateIn,from(side),winPercent,barPercent,words,score(viewer); centipawns,mate,ofEngine}, MoveCode{encode,decode,decodeWords}, GradedPlies(graded,total,evals,best,grades){gradeAt,evalAt,bestAt,with(delta)}, GradeDelta(from,graded,total,evals,best,grades).fit(known,isFinal):DeltaFit, ReviewLine(startFen,startPly,ucis) throws FenException {moves,size,fenAt,checkAt,moveBefore,sideAt,numberAt,textAt,positionLabel,nearestPly}, GameGrades(line,plies?){gradeAt,evalAt,bestAt,reasonAt,rows,strip(ply,7),graph(viewer):EvalGraph; counts(yours,opponents)}, MoveReason, AnalysisState, AnalysisProgress{of,writing}, WritingStep, ReviewText{queued,running,writing,failed,retrying,engine,accuracy,ungraded,title,meta,shortOpening,clean}, Moment(ply,moveLabel,playedSan,grade,bestUci,bestSan,accept,line), MomentRun(game,moment){play(uci),pick(plan),reveal(),showLine(skipToEnd),step(),board:MomentBoard,phase,outcome,attempts,isLinePlaying,header(i,n),triedText,foundText,playedText,bestText; LINE_STEP_MILLIS=600,resumeIndex,firstOpen}, PlanChoice{key,label}, MomentOutcome{key}
:core:engine: everything is internal; inject EngineHost (Hilt singleton)

### gaps

- The 200 random bot games against the development server (04 section 12, 'before release') were not played: that needs the server. Locally AdjudicationTest checks results with my own port of the server's rules.
- The engine ran on one arm64 emulator with 4 KB pages only. armeabi-v7a and x86_64 are built but never ran here. No real phone and no device with 16 KB pages was used; for 16 KB only the alignment of the files is proven.
- R8: no feature uses EngineHost yet, so the shrinker removes the engine from the release app. The keep rule for the JNI names is therefore not proven. Run one bot game in a release build when the game feature exists.
- The ladder is not final: the README of packages/native-engine says the final calibration games are still to be played and that rung 2200 (16,000 nodes) is a guess. The app reads the file at build time, so a new table needs no code change.
- Left out of the review port because they belong to the server: STATS_V1, ERROR_LOG_V1 and the best decision sentence. Their web tests are not ported.
- Also not ported from the web's review model: phaseOf (payload to screen state) and viewerLost, because they only read the payload. The review feature has to write them; the texts and progress for each state are in ReviewText and AnalysisProgress.
- Deliberate differences from the web's bot game: undo also gives the clocks back after a server snapshot, and the bot's clock stands still while the app is hidden.
- Another deliberate difference: a promotion letter on a normal move is dropped in the trainer's answers, where the web echoes it. A board never sends that.
- The rule 'the engine sees repetitions' is tested only as 'the full move list is passed on'; there is no test of the engine's choice in a repetition here.

### notesForOthers

- Changed since the scaffold: EngineRequest has a last parameter `game` (default ""). BotPlayer now takes the seed in its constructor: BotPlayer(engine, seed).move(line, elo). It fills `game` itself, so the hash is cleared for another game without a call to newGame().
- Game and Practice screens: call engine.hold() when the screen opens and close it when it goes. hold() also starts the engine, so `state` goes Starting, then Ready or Failed. The Retry button calls newGame(), which throws EngineException if the start fails again.
- Cancel the coroutine of the search on undo, resign, leaving the screen and app to background: the host stops the engine then, but it does not watch the app lifecycle itself. After an EngineException a bot game can play BotPlayer.firstLegalMove(line).
- Practice: seed = BotEngine.practiceSeed(source); the reply waits BotManners.thinkDelayMillis(random, legalMoves, null). Keep PracticeGame.save() under a key for each target. Show PracticeText.hint(level, fen, best, CoachHint.text(...)) first, then replace the words with the answer of POST /api/coach/hint.
- Lessons: keep LessonRun.hintedPlies on the device with the content version, for each lesson, and give it back with restoreHints(). Send nothing until the first play, next, previous, move, hint or show. Use a new runId for each start, also for a resume. Map LessonSignal to :core:data's LessonEvent and CheckpointOutcome.wire to CheckpointResult.key.
- Review: map ReviewAnalysis(gradedPlies, totalPlies, evals, best, j) to GradedPlies and the socket's analysis:progress to GradeDelta. On DeltaFit.GAP load the review again; after APPLY set the status to running and clear failure and queue. MoveGrade.key is the name for icon and colour. EvalGraph gives x and y from 0 to 1, with y = the viewer's chance to win (draw it upwards).
- My types are domain types without wire formats. Some names are close to :core:data models (LessonRun and Lesson, Moment and KeyMoment, MomentOutcome and MomentResult, MoveGrade and Judgement, TrainGrade and Grade), so features map between them.
- Licences screen: show the chess.js notice (BSD-2-Clause, Jeff Hlywa; the text is at the top of core/chess/.../rules/Position.kt) and LICENSE plus NOTICE of packages/native-engine.
- When a web file behind the port changes, run in apps/android/core/chess: ../../../../apps/web/node_modules/.bin/tsx golden/make-golden.mts (and golden/make-fixtures.mts), then :core:chess:test. A failing test then shows which rule moved.
- I did not stop the Gradle daemon, because the farm notice says all agents share one.

## android:scaffold

### done

- apps/android exists: Gradle 9.8.1 wrapper with checksum, settings.gradle.kts with all 19 modules, libs.versions.toml, and convention plugins in build-logic (rc.android.application, rc.android.library, rc.android.compose, rc.android.compose.runtime, rc.android.hilt, rc.android.feature, rc.serialization and others). Every module compiles, so nobody needs to touch settings.gradle.kts.
- Build types: debug (dev back end), staging (R8, dev back end), release (R8 full mode with resource shrinking, production). BuildConfig: APP_ENV, SITE_ORIGIN, SOCKET_ORIGIN, CLERK_PUBLISHABLE_KEY, RC_STORE_PURCHASES (-Prc.storePurchases=false hides purchases). Signing reads signing.properties (untracked) and falls back to the debug key. Compiler warnings and lint warnings fail the build.
- :core:data contracts: AppRoute with parser and web paths, Navigator, ScreenRegistry, all service interfaces, Me and Preferences models, API request and error types, LichessReturns, PushChannel, Hilt slots.
- App shell: one activity, edge to edge, splash screen, 56 dp five-tab bar (R19), one Navigation 3 back stack per tab, predictive back, top bar with the owner's logo and an avatar slot, immersive routes hide the bars. Hosts for bottom sheets, dialogs and toasts, the account sheet, a sign-in and onboarding gate, and state restore after process death.
- Links: schemes replaychess and tech.playchess.app; app links on www.playchess.tech and the dev host only (R23). Paths equal APP_LINK_PATHS in apps/web/lib/native/association.ts, and a unit test compares the two.
- Debug-only intent extras rc_fixtures and rc_route. The strings are not in the release dex, and rc_route has no effect in the release build.
- Network security config (cleartext only to 10.0.2.2, debug only), backup rules that allow one file only, FCM service that stays silent without google-services.json, notification channels, adaptive and monochrome launcher icon made from the existing logo (R21).
- scripts/{build,test,run-emu,screenshot,create-avd}.sh, README.md, .gitignore, signing.properties.example. AVD definition rc_phone created (1080x2400, 420 dpi, API 37 google_apis arm64).

### publicApi

Package root tech.playchess.replaychess. Text below is exact unless it says "see file".

core.data.route
- AppRoute (sealed, @Serializable; see AppRoute.kt and RouteTypes.kt), AppTab{Home,Play,Train,Learn,Review}.root
- RouteChrome{TabRoot,Detail,Immersive,Sheet}; ext vals AppRoute.chrome, .tab, .isTabRoot, .worksSignedOut, .label, .webPath: String?
- RouteParser: parse(link): LinkTarget? (Screen|SitePage|External), route(link): AppRoute?, url(path): String

core.data.nav
- Navigator: push(route), present(route), replace(route), pop(), switchTab(tab), showPaywall(reason = PaywallReason.Required), open(link): Boolean, openSystemURL(url); LocalNavigator
- fun interface FeatureScreens { fun register(registry: ScreenRegistry) }; inside: registry.screen<AppRoute.X> { route -> ... }

core.data.service
- AppServices: api, session, prefs, realtime, engine, sounds, haptics, outbox, analytics, clock, sessionOrNull, prefsOrNull; LocalAppServices. A getter throws an error naming the module when nothing is bound.
- SessionStore: state: StateFlow<SessionState>, suspend refresh(), suspend signOut(); SessionState{Loading,SignedOut,Connecting(userId),SignedIn(me,stale)}; AuthTokens: suspend token(forceRefresh=false): String?
- PreferencesStore: preferences, sync, device (StateFlows), update{}, updateDevice{}, suspend refresh(), suspend flush()
- Realtime: status, auth, hold(RealtimeHold): AutoCloseable, events(name): Flow<JsonObject>, suspend command(name,payload,timeoutMillis): CommandResult, onEveryConnect(suspend () -> Unit): AutoCloseable
- ServerClock: nowMillis(), offsetMillis, seed(sentAt,receivedAt,serverNow), ping(same), deviceMillis()
- Outbox: waiting, suspend add(OutboxEntry), suspend flush(timeoutMillis=3000): Boolean, suspend clear()
- SoundPlayer: prepare(), play(cue: SoundCue, byOpponent=false); Haptics: perform(cue: HapticCue); Analytics: track, screen, identify, reset
- PushTokenSink.onToken(token); PushClickReporter.onClicked(id, signature)
- LichessReturns: pending: StateFlow<LichessReturn?>, offer(link): Boolean, consume(); LichessReturn(code,state,error)
- AppConfig(siteOrigin, socketOrigin, clerkPublishableKey, environment, versionName, versionCode, storePurchases).clientHeader; LaunchOptions.fixtures: String?

core.data.api
- ApiClient: suspend send(ApiRequest<T>): ApiResponse<T>, stream(ApiRequest<*>): Flow<ServerEvent>, suspend clearCache(); builders apiGet, apiPost, apiPut, apiPatch, apiDelete; ApiError, ApiException, ApiErrorCode, newIdempotencyKey

core.data.push.PushChannel: ofKind(kind), createAll(context), systemSettings(context): Intent
core.data.model.DevicePreferences.FILE = "device_preferences"

core.chess.engine.EngineHost: state, hold(), suspend newGame(), suspend search(EngineRequest): List<EngineLine>, stop()

core.designsystem
- theme: RcTheme(dark, motion){}, RcTheme.colors/.type/.reduceMotion, RcChromeFontScale{}
- shell: RcTopBarContent(title, backLabel, actions); LocalRcOverlays.current: toast(RcToast), dialog(RcDialog), sheet(title){}, closeSheet(), clear()

Hilt: a feature binds its XxxScreens with @Binds @IntoSet (already in each feature). A service is bound with @Binds @Singleton in its own core module.

### gaps

- rc_phone was created but never started. ARCHITECTURE 5.2 forbids starting your own emulators, so the proof ran on rc_farm_1 with the same settings. The part of run-emu.sh that starts rc_phone was not run.
- No feature screens exist. Every route shows a page that says 'This screen is not in the app yet.' That page must not be reachable in a store build.
- Only ServerClock, SoundPlayer, Haptics and an empty Analytics are bound. ApiClient, SessionStore, AuthTokens, PreferencesStore, Outbox, Realtime, EngineHost, PushTokenSink and PushClickReporter have interfaces only.
- Because SessionStore is not bound, the app opens straight into the tabs. The sign-in and onboarding gate is tested in unit tests only, not on a device. The same goes for the avatar photo and initials, the theme row and Sign Out in the account sheet.
- rc_fixtures only stores the scenario name in LaunchOptions. The fixture transport is not built.
- Push was tested from the parsed message onward. Nothing was received from Firebase: there is no google-services.json.
- App links are not verified by Android: that needs assetlinks.json live with ANDROID_PACKAGE and ANDROID_CERT_SHA256 set. Links were sent with adb.
- The staging APK was built but not launched. The upload key and the .aab bundle were not tried. scripts/build.sh bundle was not run.
- The themed (one-colour) icon was looked at as an image only, not on a phone. The icon and splash are placeholders from the existing logo until its remaster arrives. In dark mode the logo in the top bar is faint, because it is the same file as on the web.
- Not tested: TalkBack, a phone below API 37, a real device, backup and restore.

### notesForOthers

- compileSdk is 37.1, not 37.0: Compose 1.13.1 and Coil 3.7.0 refuse to build against less. I installed platforms/android-37.1, ndk/28.2.13676358 and cmake/3.31.6 into the shared SDK. 12 section 2.3 should say 37.1.
- Hilt 2.61 cannot read Kotlin 2.5 classes, so build-logic forces kotlin-metadata-jvm 2.5.0. Remove it when Hilt catches up.
- When you install over a running app on Android 17, run 'adb shell am force-stop tech.playchess.app' first, or use scripts/run-emu.sh. Otherwise your rc_route start is thrown away and you see Home.
- To add a screen, edit only XxxScreens.kt of your feature: registry.screen<AppRoute.X> { route -> ... }. To add a service, bind it in your core module. Neither needs a change in :app.
- The shell already pads for the top bar, tab bar and navigation bar and consumes those insets. Do not add them again in a screen. Immersive routes get the full window and handle insets themselves.
- RcSize.tabBar in the generated tokens is still 64; ruling R19 says 56. The shell uses its own 56 dp constant. packages/native-design should change the token.
- RcMotionSetting.Full ignores the system's reduced motion, against R14. RcTheme corrects it, so always read RcTheme.reduceMotion and never call reduces() yourself.
- Lichess linking: the activity hands https://<site>/native/lichess and tech.playchess.app:/lichess to LichessReturns. Collect pending in the screen, compare state, then call consume().
- Keep device settings in the DataStore file DevicePreferences.FILE. It is the only file Android backs up. Never store a token there.
- firebase-messaging 26 marks getToken() and onNewToken as deprecated in favour of installation ids. The worker (notify/fcm.ts) sends to message.token, so the app keeps tokens. Decide later whether to move both sides.
- New web paths go into APP_LINK_PATHS first, then into the Android manifest: AppLinksTest fails if they differ.
- Nothing is committed. The emulator is released and my Gradle daemons are stopped.

