# iOS foundation: what the builders handed over

Reports of 25 December 2026, unchanged. Where one says "not wired yet", the integrator at the top came later and wins. Speeds and gaps are as reported.

## Integrator (latest)

The iOS base in `apps/ios` is ready for the feature teams: every service is connected in live and fixture mode. It took about 52 minutes instead of 40, mostly on build timing. Nothing is committed.

## What is connected
- **Live mode:**
  - One engine for the app, with Clerk session, API client, preferences, outbox, writes, and the real sound and haptic players.
  - The socket with its server clock, `data.listen`, and `UserEvents` (toasts, badges, app life cycle).
  - System notice, maintenance and 426, plus push detach before sign-out.
- **Fixture mode:** recorded answers under the real stores, the scripted socket, the frozen clock, the real engine and bundled pictures.
- **Pictures:** 6 neutral avatars, 9 legend plates made from our own chess pieces and 1 share card, in `packages/native-fixtures/images` (228 KB). None of them are in the Release app.
- **Server switch:** `-RCServer local`, the scheme "ReplayChess Local", or `scripts/run-sim.sh --local --as O`.
- **README:** "Start here", a table of what exists, and the component list.

I fixed three things along the way:
- After sign-out, a folder named after the person's account ID stayed on the device. The whole folder is now deleted, and features keep personal files in `services.files.folder(_:of:)`.
- A socket token requested before sign-out could have been used for the next person.
- `playchess.tech` is out of the app's link hosts.

## Proof
| Check | Result |
|---|---|
| `scripts/live-check.sh O P`, local server | Passed: O signed in, `/api/me` and `/api/home` read, socket live, engine answered 1. e4 with e7e6; after sign-out nothing of O was left, also with P signed in |
| Same check on the deployed dev site | Passed |
| Fixture scenarios in the simulator | 7 launches over 6 scenarios opened the right screen; avatar and Train badge show |
| App unit tests / shell UI tests | 30 / 9 passed |
| Package tests on the Mac: data / realtime | 116 / 149 passed; data tests also pass in the simulator |
| Fresh git worktree | Debug and Release both build with `scripts/build.sh` |

## Build times
These are first builds of a new worktree with `-jobs 6`, on a busy Mac:

| Setup | Time |
|---|---|
| Shared packages, no compile cache | 148 s and 142 s |
| Compile cache on, new worktree | 51 s |
| Same worktree, build folder deleted | 34 s and 69 s |

- **Under load:** one new-worktree run through `build.sh` took 107 s, including a 9 s wait for a farm slot, while other builds were running.
- **What is cached:** other packages compile once per Mac; our own modules compile once per worktree.
- **Disk:** a Debug build folder is about 1 GB instead of 5 GB. The shared cache is at 4.4 GB and I set no size limit, so watch it.
- **Not measured:** incremental builds.

## Still missing
- Feature screens are still "not built yet" placeholders, including sign-in, maintenance and update required.
- There are no Sentry or PostHog keys. Push cannot arrive because the deployed worker has no APNs keys.
- `RCToast` has fixed durations, so a challenge cannot stay for 60 s. Only one toast shows at a time, so of several waiting messages only the last is seen. Both are for ios:board.
- From reading the code, an API answer still on its way at sign-out could be written to the old person's folder afterwards. I did not test this.
- Android needs `packages/native-fixtures/images` in its debug bundle.
- I did not run the RCDesign, RCBoard or RCChess package tests, or `screenshot.sh --local`.

The simulator is released and my temporary worktrees and build folders are gone. The shared `spm` and `compile-cache` folders stay for the teams.

## ios:data

### done

- APIClient (RCData/API): bearer token per request, no cookies, no Origin, x-rc-client, idempotency keys, ETag disk cache keyed by user, one forced token refresh on 401, retry policy, error envelope plus legacy string errors, redirects followed without the token, signals for 401/402/426/maintenance
- DTOs and APIRequest factories for the consumer endpoints of 01 section 7 and Appendix A and the new endpoints of 08-11 (Sources/RCData/Models/*.swift). Unknown fields are ignored and unknown enum values become .unknown
- CoachClient (SSE: ask, retry, stop) and EventStreamParser
- SessionStore (GET /api/me, entitlement, flags, sign-out wipe, install wipe), PreferencesStore with patch-only writes, ConsentSync, SystemStatusStore, per-user disk files, durable AttemptOutbox and WriteQueue, and DataLayer that wires them
- Link router: path to AppRoute, with table tests for every path family
- ClerkAuthProvider in RCFeatureAuth behind AuthProviding. A debug-only signIn(ticket:) hook reads RC_SIGN_IN_TICKET for tests against dev
- FixtureTransport, FixtureData and AppServices.fixtures(...) read packages/native-fixtures. The offline scenario is built in FixtureData, not as a folder
- App wiring in the app target: Composition.parts, AppModel, RootView, Telemetry (session replay code removed, rates fixed at 0), ServiceTests, README
- Fixed from the check of Swift requests against the zod registry: a shared position from a game sends only sourceGameRef and sourcePly; share codes in paths are lower case; LessonProgressUpdate.runId is a UUID; the opening family is lower case
- Fixed after running the app against dev: DataLayer.start() did nothing if listen(to:) had been called first, so the app stayed on the splash screen. A test covers it. RootView now also works out its root at the first frame

### publicApi

RCData
APIClient(baseURL:clientHeader:auth:transport:cacheFolder:clock:jitter:now:) : APIClientProtocol
  send(_ APIRequest<V>) async throws(APIError) -> APIResponse<V> (.value .status .etag .serverDate); value(_:); data(_:); events(_:); openEvents(_:); upload(_:to:); cached(_:); keep(_:as:); markStale([prefix]); signals: Broadcast<Signal>; onServerDate(_:)
APIRequest factories, e.g. .me() .home() .badges() .trainToday() .bank(_:) .bankNext(_:cursor:) .weakness() .createSession(_:key:) .session(ref) .sessionSummary(ref) .sendAttempts(_) .myGames(_:cursor:) .review(ref) .sharedReview(code) .playHub() .createChallenge(_:key:) .challenge(code) .sharePosition(NewSharedPosition,key:) .tournaments(tab,cursor:limit:) .tournament(slug,code:) .legends() .lessons() .lesson(slug) .saveLesson(slug, LessonProgressUpdate(runId: UUID, events:, from:)) .openingIndex(family:) .accounts() .importStatus() .myProfile() .myProfileOverview() .membership() .applePurchase(signedTransaction:) .preferences() .patchPreferences(_:baseVersion:) .consent() .setConsent(_) .systemNotice() .help() .legal(LegalText) .registerPushDevice(_) .removePushDevice(deviceId:) .deleteAccount(confirm:appleAuthorizationCode:); request.reloading() skips the stored copy. Full list: `static func` in Sources/RCData/Models/*.swift
NewSharedPosition.Source.game(ref:ply:) (no fen); LessonEvent.seq starts at 1
CoachClient(api:clock:) .ask(CoachQuestion) / .retry(messageRef) -> AsyncThrowingStream<CoachStreamEvent, any Error>; .stop(id) async
@MainActor SessionStore(api:auth:parts:defaults:): state, me, loadError, isSignedIn, isMember, flag(_:), start(), refresh() async throws(APIError), refreshIfStale(), update(_:), signOut(), add(any PersonBound), onSignOut(before:after:)
@MainActor PreferencesStore: value, device, sync, update { }, updateDevice { }, flush(), refresh(ifOlderThan:), retrySync()
AttemptOutbox: pendingCount, blockedBy, enqueue(OutboxEntry) async throws, flush(), receipts(); OutboxEntry(TrainAttempt) throws; OutboxReceipt.results: AttemptResults?
WriteQueue: pending, enqueue(QueuedWrite(id:_ request, at:)), deliver(_:within:) -> QueuedWriteResult?, remove(id), flush(), results()
SystemStatusStore: notice, updateRequired, updateAvailable, refresh()
DataLayer(config:auth:transport:cacheFolder:files:defaults:now:): api, session, prefs, outbox, writes, system; start(watchesNetwork:), listen(to: any RealtimeProtocol), sendWaiting(), becameActive()
AppServices.fixtures(_ scenario, config:engine:realtime:sounds:haptics:push:asksConsent:); AppServices.loadedFixtures(_:config:) async throws
RCFeatureAuth
@MainActor ClerkAuthProvider(publishableKey:): AuthProviding: token(forceRefresh:), userID(), signedInStates(), signOut(); DEBUG signIn(ticket:)
App target
Composition.parts(config:options:push:) -> AppParts { services, data: DataLayer?, socketLifecycle: RealtimeAppLifecycle? }; AppModel(config:options:parts:push:)
Launch: -RCFixtures <scenario>, -RCRoute <path>, -RCConsent ask; env RC_SIGN_IN_TICKET (debug builds)

### gaps

- 8 reads could not be checked on dev. /api/me/profile, /api/me/profile/overview, /api/play/hub, /api/catalog/lessons, /api/help and /api/content/legal/terms answered 404 and GET /api/me/blocks 405; their routes were added in commit 4e933436 of this worktree, so they are probably not deployed there yet. They are checked against fixtures and contracts only
- GET /api/me/push-subscriptions and GET /api/me/deletion-preview answered 404 on dev. Both routes sit behind the account-v3 gate, which is probably off for user P; I did not confirm that. If it is off for other people too, their device list and deletion preview will also be 404
- The only write made on dev was the preferences patch. All other writes, the coach stream, purchases and uploads were tested with stub transports or fixtures, not live
- No recorded answers for DELETE /api/me, GET /api/profile/{ref} and GET /api/train/sessions/{ref} (test list Shapes.notRecorded)
- The real Clerk sign-in UI, Apple and Google sign-in and an online sign-out were not run here; only ticket sign-in was
- After an offline sign-out the Clerk session stays valid on the server until it expires; the device's own data and token are removed
- There is no picture loader in the package for fixture://images/<name> addresses. Screens must show initials or a placeholder until one exists
- The Swift-to-zod request check and the live check are scratch scripts in /private/tmp/claude-501/s/659206528730/scratchpad/ios-data, not part of the repository or CI
- One type name clashes: GamePhase exists in RCData (Navigation/RouteTypes.swift) and in RCRealtime. Qualify it with the module name when importing both

### notesForOthers

- packages/native-fixtures was built by its own agent, not by me: 30 scenario folders and the schema tests. The errors scenario is split into errors, errors-401 ... errors-html
- Swift trap: JSONValue is ExpressibleByNilLiteral, so `condition ? nil : jsonValue` gives JSON null and not Optional.none. Write `if ... { return nil }`
- Challenge and tournament codes stay upper case; codes of shared reviews and positions are lower-cased by the factories. Pass codes as the router gives them
- Use prefs.ai and prefs.sound.haptics (synced) for AI permission and haptics, not device.coachConsentAt or device.haptics
- Paywall: after a purchase, refresh the session and call outbox.flush() and writes.flush(); answers held back by a 402 are then sent
- Learn and Review: send progress writes through services.writes (QueuedWrite) so they survive a lost connection. Each LessonProgressUpdate needs one UUID per run
- Training: put answers in services.outbox with OutboxEntry(TrainAttempt(...)) and read receipts(). Do not call .sendAttempts directly
- I edited app-target files made by the scaffold agent: ReplayChess/App/Composition.swift, App/AppModel.swift, Shell/RootView.swift, Services/Telemetry.swift, ReplayChessTests/ServiceTests.swift and apps/ios/README.md. Composition.services(...) is now Composition.parts(...)
- UI tests against dev: pass SIMCTL_CHILD_RC_SIGN_IN_TICKET to simctl launch with a one-time ticket made on the Mac. The hook is compiled only in DEBUG builds
- Dev needs a deploy of the native server routes before the screens for Play hub, lessons, help, legal, blocks and own profile can work live
- Nothing was committed or pushed. The simulator lease ios-data is released

## ios:realtime

### done

- Transport: Engine.IO v4 / Socket.IO v5 client over URLSessionWebSocketTask, WebSocket only. No Origin header, no cookies, proto is the number 2. Covers ping timeout, acks with timeouts and the payload limit. Commands already sent are flushed before the socket closes.
- Connection manager: ref-counted holds, back-off, token fetch and refresh, unauthorized and upgrade-required states, network path changes, resync after missed events or a server restart. Background and foreground rules follow 03 §20: a live game keeps its socket and reconnects at once on return; a search ends in the background.
- Server clock: seeded from session:hello and sampled with clock:ping.
- Ports of packages/game-core/src/client/reducer.ts and viewState.ts as ClientGame and GameViewState. All 50 golden transcripts are green. A recorded comparison with the web code is green too: 337 games, 6,625 reducer steps, 957 views.
- LiveGameController behind the GameController protocol: join rounds, sync, premove, one-move outbox, draws, rematch, resend after rate_limited, reload.
- Queue: QueueModel (the web's queue machine) and QueueController.
- Arena: ArenaEntry (port of reduceArena), ArenaStandings (deltas, gap detection), ArenaStore (one per connection) and ArenaRoom.
- User room: UserEvents (membership, badges, system notice, resync, notices held back while the app is away), UserNotice as the source for toasts, ChallengeWatch, PresenceWatch, liveGames.
- Fixture mode: ScriptedServer plays the socket scripts of packages/native-fixtures under the real RealtimeConnection. RealtimeConnection.fixtures(scenario) reads the launch argument -RCSocket <name>. All of it is inside #if DEBUG; a release build of the module contains 0 ScriptedServer symbols.
- Composition.swift: one edit, so fixture mode now gets realtime: RealtimeConnection.fixtures(scenario). It is the only file I changed that I did not create.
- Two repeatable checks against real servers, kept in the repo and skipped unless their environment variables are set: Tests/Vectors/realtime/live-check.mjs (dev server) and Tests/Vectors/realtime/local-check.mts (the repo's own socket server, in memory).

### publicApi

import RCRealtime (package ReplayKit)

RealtimeConnection: init(config: AppConfig, api: any APIClientProtocol); init(url:build:tokens:transport:time:network:random:); status; auth: RealtimeAuthStatus; serverClock: SyncedServerClock (a ServerClock); arenas; hold(_ kind) -> RealtimeHold; events(_ names) -> AsyncStream<RealtimeEvent>; request(_:_:timeout:); send(_:_:); command(_:_:) async throws(RealtimeError) -> Ack; on(_:_:), onStatus, onLifecycle -> RealtimeSubscription; room(join:leave:); refreshToken(); reconnect(); setSignedIn(_:); enterBackground(); suspend(); enterForeground(). DEBUG: static fixtures(_ scenario: String, arguments:)
RealtimeEvent.hello / .resync. Ack = .ok(JSONValue) | .refused(AckError {code: AckCode, message, state, retryAfterMs, body}).
RealtimeProtocol additions: .arenas: ArenaStore; liveGames(_ pool: RatingPool? = nil) async throws -> [LiveGameCard]

UserEvents: init?(_ services: AppServices); init(_ connection, session:, system:, random:); onNotice: (UserNotice) -> Void; start(). It creates RealtimeAppLifecycle itself on iOS.
UserNotice {id, kind: .info|.success|.achievement, text, action: Action? {title, route: AppRoute}, seconds: Double?}

protocol GameController: game: ClientGame, serverNow, act(_ GameAction), move(_ uci), premove(_ uci?), ready(), abort(), resign(), offerDraw(), answerDraw(accept:), offerRematch(), answerRematch(accept:), cancelRematch(), reload() async; extension: view: GameViewState, move(_ UCIMove)
LiveGameController(_ state: GameState, pairCapped: Bool, realtime:, snapshot: () async throws -> GameState): attach(), detach(), ref, report: GameResultReport?, joinProblem, onOutcome: .open(ref:) | .ended | .ratingsChanged
GameViewState {primary: GameScreenState, modifiers, zone, actions, bar, toast, status, me, opponent, countdown, board, ...}: codes and numbers only, no copy.

QueueRequest(tc: TimeControl, position: OnlinePosition = .legend, color: ColorChoice = .random)
QueueController(_ request, realtime:, api:) or (_, realtime:, liveGame:): model: QueueModel, elapsed, remaining, heldFor, left(until:), start(), stop(), cancel(), retry(), playBot(), botFailed(retryAfter:), openGame(), onOutcome: .open(gameRef:) | .cancelled | .paywall
QueueModel.State: initializing, searching, widened, matched, timeout, ... ; Failure.Kind: general, inGame(ref:), rateLimited(retryAt:), moved, stopped, botFailed(retryAt:), paywall

ArenaStore: entry(_ slug) -> ArenaEntry, searching, now, find(_ slug) async -> .searching | .refused(AckCode, reason:, gameRef:, retryAfterMs:) | .notConnected, cancel(_:), opened(_:in:), ended(_:in:), dismissBanner(_:)
ArenaRoom(_ slug, mode: .arena | .strip = .arena, myRef: String?, realtime:): settable snapshot, me, standings, participants; topBoard, justJoined, delayedTo, entry, now; attach(), detach(), find(), cancel(), openGame(); onReload: .snapshot | .me | .standings(minVersion:); onOutcome: .open(gameRef:) | .ended(isInGame:) | .cancelled(reason:)
ArenaStandings(_ page: Standings): rows, total, version, isComplete, lastRank, append, row(of:)

ChallengeWatch(code:realtime:onEvent:): events .accepted(gameRef:by:) | .declined(by:) | .reload; attach(), detach()
PresenceWatch(of userRef:, ticket:, realtime:, newTicket:): presence: Presence? {online, activity? {gameRef, label, spectatable}}; attach(), detach()

### gaps

- The live app has no connection yet. Composition.swift builds AppServices without a data layer because no AuthProviding (Clerk) exists. Only fixture mode is wired.
- UserEvents is not started anywhere. It belongs in AppModel, which is not mine, so no toasts, badge updates or app lifecycle handling run in the app yet, also not in fixture mode.
- On the dev server presence was only checked with an invalid ticket: the server acked with an empty list. The flag account-v3 is off there for the E2E members, so the API gave no ticket. The full presence path ran only against the local server.
- No match was made on the dev server, and no arena was joined there. The queue was joined and cancelled; queue matches and arenas are tested with the scripted server only, because the local server has no database.
- Background, suspension and network changes were tested with simulated events, not on a real device. iOS's real suspension time still needs a device test (03 §22.3).
- No screen uses these controllers yet, so nothing was checked visually beyond the app shell starting.
- live-check.mjs and local-check.mts are run by hand; they are not part of any CI job.

### notesForOthers

- Live wiring, once Clerk's AuthProviding exists: `let connection = RealtimeConnection(config: config, api: data.api)`, pass it as realtime:, pass connection.serverClock as clock:, and call data.listen(to: connection).
- AppModel: keep `let events = UserEvents(services)`, set `events?.onNotice` to show a toast (text, kind, action.title opens action.route, seconds), then `events?.start()`. Do not create RealtimeAppLifecycle as well: UserEvents does it.
- iOS data: APIRequest.player(ref:) (/api/profile/{ref}) fails on dev with client_contract_mismatch. The route is deprecated and returns the old body while account-v3 is off. Use the username routes.
- Everybody testing on dev: account-v3 and launch-edge are off for E2E member O or P (the one read). /api/me/profile answered 404 there; the other account-v3 routes should too (players, blocks, push devices, deletion). The orchestrator may want the flag on before screens are checked against dev.
- Game feature: give LiveGameController the state of GET /api/games/{ref}; attach() on appear, detach() on disappear. Use view.board.input to decide what a drag does. Keep the screen awake while game.isPlayingNow.
- Between a first move and the next phase the server sends two messages. Input in that instant is ignored, as on the web. UI tests should wait for board.input == .move.
- Queue screen: start() on appear, stop() on disappear, keep the screen awake while searching. The screen owns all copy; the model gives codes and numbers only.
- Tournaments: set snapshot, me and standings on ArenaRoom from the API and answer onReload by loading again. A search goes on across screens through services.realtime.arenas and ends when the app goes to the background (banner .left).
- Share screen: use ChallengeWatch. Reviews, imports and the bank read services.realtime.events(...) themselves and load again at RealtimeEvent.resync.
- Fixture mode: -RCFixtures <scenario> plus -RCSocket <script name> plays only that socket script. Without -RCSocket, opening a screen starts its script.
- Swift trap: JSONValue accepts nil literals, so `nil` in a closure or ternary with inferred type becomes JSON null. In #expect, write ArenaEntry.Mine(...) and not .init(...) as an argument.
- Android realtime can reuse Tests/Vectors/realtime/game-client.json.deflate (raw deflate JSON; record.sh rebuilds it) and local-check.mts as the model for a check against the real server.
- To run the real-server checks: build with `RC_AGENT=<you> scripts/test.sh --mac RCRealtimeTests`, set RC_SCRATCH to ~/.config/replay-chess/build/native/dd/<you>/spm, then follow the comment at the top of each script. My build folder dd/ios-realtime (4.4 GB) can be deleted. My simulator is released.

## ios:chess

### done

- Rules (RCChess/Rules): one-to-one port of chess.js 1.4.0 (board, FEN, SAN, moves, repetition, end tests, perft), ends, insufficient material, time-out result, material, premoves, illegal-move explanations, time controls and pools, rule texts, plus exchange/fork/pin helpers for hints and reviews.
- GameClock and ClockText.
- LocalGame: the bot game runner with study time, pause/resume, undo, draw offers, journal, checkpoint and completion bodies. BotGameCheck is the port of adjudicate.ts; debug builds run it before sending an end.
- BotGame (@MainActor @Observable controller), BotGameOutbox (journals on disk, retries, unfinished device games) and BotGameFiles.
- BotEngine: bot move choice, exact port of chooseBotMove with its 32-bit dice, on our own engine's ladder (values copied from ladder-native.json; a test compares the two). Also draw manners, think delay and BotHint.
- PGN export.
- Trainer: PreparedPuzzle, PuzzleRun, OpeningLine, OpeningRun, ExerciseBoard, SolveRecord (suggested grade, note, streak, score), SecondPass (the Again re-queue of 07 section 8.3), PuzzleRating (the Glicko-2 preview of 07 section 8.4).
- Lessons: LessonScript, LessonPlayer, LessonPace, LessonScore.
- Practice: HintText (port of coach/hint.ts), PracticeGame, PracticeSession, PracticeHint.
- Review: Judgement, Evaluation, GameGrades (live merge, counts), GameLine, EvaluationGraph, ReviewText (reasons, progress, failure line), KeyMoment and MomentRun.
- RCEngine: ChessEngine actor over packages/native-engine with every rule of 04 section 2.1: 16 MB hash, 8 s start limit, stop at 3 s with the best move so far, replacement 5 s after an unanswered stop, freed 60 s after the last user, hash cleared for a new game, settings per search, cancellation that is never lost, one search at a time.
- Golden vectors, perft positions, the 14 rule games, every puzzle fixture and the web unit tests named in 04 section 10 are ported or read from the repository, apart from the parts listed under gaps.

### publicApi

import RCChess (Foundation only). Milliseconds = Int.

RULES
enum Side: String {white="w",black="b"} .opposite .name; enum PieceKind: String {pawn="p"...king="k"} .name .letter .value; Piece(side, kind) .fenLetter; Square("e4") / Square(index: 0=a8) / Square(file:rank:) .name .file .rank .isLight .offset(files:ranks:) Square.all; UCIMove(from:to:promotion:) / UCIMove("e7e8q") .uci
struct Move {side, piece, from, to, captured?, promotion?, castling?, isEnPassant, san, isCapture, squares: UCIMove, uci}
struct Chess: init(); init(fen:) throws(FENError); turn fullmoves halfmoves ply subscript(Square) pieces king(_:) attackers(of:by:) isAttacked(_:by:) castlingRights(_:) fen enPassantSquare isCheck isCheckmate isStalemate hasLegalMove isThreefoldRepetition isFiftyMoves isInsufficientMaterial isDraw isGameOver legalMoves legalMoves(from:) legalUCIMoves destinations(from:) hasMateInOne perft(_:) removing(_:); mutating play(UCIMove)/play(uci:)/play(san:) -> Move?, undo() -> Move?
enum FEN: initial isValid problem sideToMove fullmove startPly isInitial positionKey pieces
enum ChessRules: splitMoves joinMoves; replay(startFEN:moves:)/replay(startFEN:sans:) throws(ReplayError) -> Replay{chess,moves,sans}; fen(after:from:); boardEnd(Chess) -> BoardEnd{method,winner}?; pieceCounts canWinOnTime(_:side:) timeoutEnd(_:flagged:) material(_:) -> Material(.label(for:)) isPromotion(_:from:to:) premoveDestinations(_:side:) isPremove(_:in:side:)
IllegalMove.explain(_ chess, from:to:mover:names:) -> IllegalMove{reason,text,toast}?
ClockSetting(initialSeconds:incrementSeconds:) presets label longLabel preset(_:) isPreset speed; GameSpeed.of(_:) .pool; RatingPool
GameText: castlingHint(_:selected:) material initials studySeconds(startFEN:) numbered(_:ply:) tookBack(_:firstPly:startPly:)

GAME
EndMethod: String (11 wire values); Clocks(white:black:run:at:) remaining(_:at:) settled stopped running flagTime charging(_:at:increment:isPremove:lagCredit:) -> MoveCharge, static initial lagCredit spent; ClockText.clock/.countdown/.tone(_:running:)/.isLow
BotGameSnapshot(ref:startFEN:human:botElo:clock:rev:moves:clocksAfterMoves:remaining:study:end:isLegend:isOnServer:)
BotGameCheckpoint, BotGameCompletion (Codable, the wire's names), BotAssists, LocalGameEnd, BotGameJournal
struct LocalGame: init?(snapshot, at:), init?(snapshot, journal:, at:); play(_:by:at:) -> Result<Played,Refusal>, tick endStudy resign abort offerDraw answerDraw undo pause resume shown(at:) journal(at:) checkpoint completion
BotGameServices(engine:outbox:time:random:checkpoint:fetch:)
@MainActor @Observable BotGame: init?(BotGameSnapshot, services:); game isThinking hint engineFailed isInAnotherWindow allowsAssists onEvent: (BotGameEvent)->Void; start stop setHidden retry play(UCIMove) endStudy resign abort setAssists undo showHint offerDraw connectionReturned refresh() async
@MainActor BotGameOutbox(store:time:send:(ref, BotGameCompletion) async -> BotGameDelivery): flush() async -> Flushed{sent,refused,kept,pruned}, unfinishedDeviceGames; BotGameDelivery(status: Int?); BotGameFiles(folder:): BotGameStore; BotGameTime.device
BotGameCheck(startFEN:human:clock:elapsed:).check(_:) throws(Problem)
PGN(ref:event:date:white:black:startFEN:moves:clocks:clock:method:winner:eco:opening:whiteElo:blackElo:site:).text() throws, .result

BOT
BotEngine(any EngineProtocol): newGame() reply(ref:startFEN:moves:elo:) bestMove(startFEN:moves:) evaluation(startFEN:moves:); BotLadder.rung(for:) .defaultElo(rating:) .rungs .strengths .fallbackElo; BotManners; BotHint{level,text,arrow}

TRAIN
PreparedPuzzle(fen:setup:solution:accept:)?; PuzzleTexts(hint:stepHints:correct:gameMoveAgain:verified:); PuzzleRun(_:texts:gameMove:namesBestMove:): phase play(_:) showHint tryAgain showSolution wait: Duration? advance() board(lastMove:) status note: ExerciseNote? hintButton hintNote record gradeNote hasTried showsStreakReset
ExerciseBoard{fen,lastMove,check,marks,ring,arrow,badge,mover}; ExerciseNote{text,tone,verified}; SolveRecord{firstTry,failed,suggested: RecallGrade,score,streak(after:),note(bestSAN:)}
RepeatableItem{itemId,pass,isScheduled,secondPass(itemId:)}; SecondPass.insert(after:in:) -> Int?
PuzzleRating(value:deviation:volatility:).after(puzzle:score:) -> (rating, change), .shown
OpeningLine(name:startFEN:moves:ideas:intro:side:)?; OpeningRun(_:at:): play(_:at:) -> Verdict? showMove wait advance(at:) result idea progress progressLabel board

LESSONS
LessonScript(legend:legendSide:startPly:endPly:startFEN:steps:intro:outro:contentVersion:), .Step, .Checkpoint, LessonBadge(wire:), LessonResult, LessonResults=[Int:LessonResult]
LessonPlayer(_:runId:at:progress:speed:): play pause tick(at:) next(at:) previous play(_:at:) showHint showMove(at:) restart(runId:at:) batch(after:atMost:) phase board badge text announcesText challenge starsLine boardLabel primaryLabel showMoveLabel fractionPlayed events; LessonPace.wait(for:at:)/.ticked(at:); LessonScore.stars/.label/.sentence(_:script:)

PRACTICE
PracticeGame(startFEN:human:)?: play takeBack canTakeBack position(after:) -> Position{fen,turn,lastMove,check,label} labels endText saved restore(_:)
@MainActor @Observable PracticeSession(_ game, source: .game|.position|.fen, elo:engine:time:random:coachWords:): start stop retry play takeBack reset view(after:) showHint; position isEngineReady engineFailed isThinking hint{level,text,arrow} viewed acceptsMoves canHint canReset intro status engineStatus memberStatus boardLabel onMove
HintText.text(level:position:best:)

REVIEW
Judgement: Int 1...12, init?(character:) init?(key:) .key .label .character; Evaluation(rawValue:) movesToMate seen(by:) winPercent whiteShare text(for:) words
GameGrades(gradedPlies:totalPlies:evals:best:judgements:): judgement(of:) evaluation(at:) bestMove(before:) merging(Update) -> .updated(GameGrades)|.stale|.gap; static countRows(white:black:you:)
GameLine(startFEN:startPly:moves:)?: moves fens checks mover(of:) number(of:) text(of:) positionLabel(after:) clamped(_:) rows(_:) strip(around:count:_:)
EvaluationGraph(_:line:viewer:): points ticks (0...1), static x(_:of:)
ReviewText.reason(_:_:ply:) .failure(startPly:totalPlies:failedAtPly:) .Progress(gradedPlies:totalPlies:writing:)
KeyMoment(ply:moveLabel:judgement:playedSAN:bestUCI:bestSAN:accept:line:); MomentRun(_:in:result:): play reveal showLine(atOnce:) wait advance phase result wrongTries board playedBadge evaluatedPosition caption note header(index:of:) playedLine; static start(saved:isCompleted:count:) firstOpen(_:)

ENGINE
EngineProtocol (RCChess): newGame() async, search(EngineSearch) async throws -> [EngineLine], stop(), lease() -> EngineLease (new; has a default). EngineLease(onEnd:) ends when released.
import RCEngine: actor ChessEngine: EngineProtocol, init(); EngineVersion.current

### gaps

- 04 section 12 asks for 200 random bot games sent to the development server. I did not send any. The same check ran locally with the repository's adjudicate() and body schemas, so the network, auth and database path is untested.
- Nothing ran on a physical iPhone. Speed was measured on the Mac only, under heavy load; there is no phone number.
- The app does not use the engine yet: ReplayChess/App/Composition.swift is outside my folders, so AppServices still holds UnavailableEngine.
- The bot ladder numbers come from packages/native-engine, whose README says the final strength measurement is still to do (2200 is provisional). When ladder-native.json changes, BotLadder.rungs must be copied again; a test fails until then.
- Left on the server on purpose: MoveCode, STATS_V1 and ERROR_LOG_V1 codecs, encoding of evaluations and conversion from raw engine scores, the list of mating moves (mates.ts) and learn/negative.json, which only server pipelines use, and the coach hint's verifier.
- Not ported because they exist only for browsers: resume guard, hydration, lazy engine host, beacon and engine download progress.
- Left to the Review feature: plan chips (Attack, Defend, ...), the moment's question and explanation texts, the cap of 50 attempts, result tallies, the review phase (queued, failed, done) and the retry countdown.
- Left to the Game and Practice features: creating a game, rematch, restart, and reading the practice context from a link.
- PracticeSession shows the engine as ready at once, because the engine starts with the first search. A failed start therefore appears at the first reply. A failed hint search in practice shows nothing.

### notesForOthers

- App shell (Composition.swift): RCEngine is already imported. Create one ChessEngine() for the whole app and pass it as `engine:` to AppServices, and to AppServices.fixtures if bot games should play in fixture runs.
- I added one requirement to EngineProtocol.swift, a file the scaffold agent wrote: lease() -> EngineLease, with a default implementation, so existing fakes still compile. BotGame and PracticeSession hold a lease between start() and stop(); any other screen that uses the engine for long should do the same.
- Type names that would have clashed with RCData were changed before release: mine are ExerciseNote (PuzzleRun.note) and HintText, while RCData keeps CoachLine and CoachHint.
- Features map RCData payloads to my types: GameSnapshot to BotGameSnapshot, LessonPayload to LessonScript, GameReview to GameLine and GameGrades, ReviewMoment to KeyMoment, the progress event to GameGrades.Update. BotGameCheckpoint and BotGameCompletion encode directly to the wire bodies.
- GameGrades.merging: call it only for a queued, running or failed review. After .updated set the status to running and clear failure and queue; after .gap load the review again.
- Game feature: call BotGame.setHidden(true/false) with the scene phase. Give BotGameOutbox a send closure that returns BotGameDelivery(status:) and call flush() at launch and when the network returns. For a signed-in non-member use isOnServer: false (ARCHITECTURE R22).
- Practice feature: call stop() when the app leaves the foreground and start() on return; save game.saved after each move and restore it into a PracticeGame before making the session. Pass coachWords only when the coach is available.
- Timed steps: PuzzleRun, OpeningRun and MomentRun expose wait: Duration?; when it is not nil, sleep that long and call advance(). LessonPace does the same for lessons.
- The arrow colour of a bot hint on the web is #0369a1. RCChess carries no colours, so use the design token.
- Android: Evaluation.text must follow JavaScript's toFixed(1), where 0.15 gives 0.1 and 0.45 gives 0.5, and the progress percentage must follow Math.round (23 of 40 is 57). My first version got both wrong.

## ios:scaffold

### done

- apps/ios project: project.yml (XcodeGen; Debug/Staging/Release configurations, schemes 'ReplayChess' and 'ReplayChess Staging'), .gitignore, README.md, Config/{Base,Dev,Debug,Staging,Release}.xcconfig, Config/Local.example.xcconfig and Config/ReplayChess.storekit (monthly 5.00, yearly 50.00, lifetime 200.00; one free week on both subscriptions). The bundle id is set in Config/Base.xcconfig; the product ids in the StoreKit file start with it and a test compares them.
- Packages/ReplayKit/Package.swift: every target of ARCHITECTURE 2.1 plus the C target CRCEngine, one test target each, the helper target RCTestSupport, Swift 6 mode, iOS 17 and macOS 14. Clerk 1.8.2 and Nuke 14.0.2 are in the package. Sentry 9.38.0 and PostHog 4.8.0 are in the app target only. swift-snapshot-testing 1.19.7 is available to the RCDesign, RCBoard and feature test targets.
- RCData contracts: AppRoute with traits, webPath and name; LinkRouter (both schemes of R23, www and dev hosts); Navigator; AppServices with 12 services; environment keys; Me, Entitlement, Preferences and APIError models; server clock; and stand-ins (Unavailable*, No*) for services that do not exist yet.
- App shell: 5 lazily created tabs, each with its own NavigationStack that keeps its state. Tab bar of 56 pt; a 64 pt rail in landscape windows at least 840 pt wide. Top bar with brand mark and avatar, or with back and title. Immersive routes hide the tab bar.
- App shell navigation: sheets and full-screen covers stack, each with its own path. There is a stack of public screens for guests (R24). A link that arrives before sign-in opens afterwards. Pages of our own site without a screen open in an in-app browser. The edge swipe goes back; iOS 26's swipe-from-anywhere is off so it does not take piece drags.
- Root states: launching, signed out, onboarding, main, unreachable, maintenance, update required. 'Not Now' at the plan step is stored per user on the device (R22).
- App services: Telemetry (Sentry without PII when a DSN is set; PostHog starts only after consent) and PushCenter (permission, APNs token to /api/me/push-devices, taps to /api/push/clicked, no banner during a live game).
- Resources: Info.plist (fonts, both URL schemes, no ATS exceptions; local networking is added to the Debug plist only), entitlements (www for production, www plus the dev host for Debug and Staging, push, Sign in with Apple), PrivacyInfo.xcprivacy, launch screen, placeholder AppIcon made from mobile_icon_perfect.png.
- Scripts in apps/ios/scripts: generate.sh, build.sh, test.sh, run-sim.sh, screenshot.sh, zoom.swift. Builds, tests and simulators go through the farm tool.
- Debug-only: launch arguments -RCFixtures, -RCRoute and -RCAppearance, a fixture session, and debug route names such as app:account.

### publicApi

FEATURES: `public enum XFeature: FeatureModule { @ViewBuilder static func screen(for: AppRoute) -> some View; static func launch(_ services: AppServices) /* optional */ }` in Sources/RCFeature<X>/<X>Feature.swift. Replace `UnbuiltScreen(route.name)` case by case. FeatureScreens.swift in the app target already calls all twelve.

ENVIRONMENT: \.services (AppServices), \.navigator (any Navigator), \.screenActive (Bool), \.tabReselectCount (Int), all RCData; \.rcReduceMotion (Bool, RCDesign; use it instead of accessibilityReduceMotion).

NAVIGATOR: push(_:), present(_:), replace(_:), pop(), popToRoot(), dismiss(), switchTab(_: AppTab), showPaywall(_: PaywallReason, context: PaywallContext = .coaching), openSystemURL(_:), open(path: String). Traits decide push, sheet or cover. A tab's root route always opens in its own tab. A route that hides the tab bar closes open sheets first.

APPROUTE: home; play(PlayHubLink) queue(QueueLink) challenge(code:) join(code:) legendStart(slug:entry:color:) sharedPosition(code:); game(ref:); tournaments(tab:selected:) tournament(slug:view:code:) tournamentJoin(slug:code:inviter:) tournamentInvite(code:inviter:) tournamentResults(slug:); train mistakeBank(BankLink) trainSession(TrainSessionLink) trainSummary(ref:graded:) weaknessProfile weaknessDrill(pattern:); legends legend(slug:) legendPositions legendPosition(slug:) legendsGuide openings openingsFamily(String) opening(slug:) openingsGuide openingDrill(slug:) lesson(slug:from:) lessonComplete(slug:) search; games(GamesFilter) review(ReviewLink) reviewComplete(ref:) reviewShare(ref:) legendCompare(ref:tab:ply:) practice(PracticeStart); coach(CoachLink); profile(tab:) player(username:tab:) playerRef(String) profileEdit; account settings(SettingsSection?) blockedPlayers privacyChoices help contact howWeGrade legal(LegalPage) maintenance updateRequired; membership paywall(PaywallReason, context:); signIn signUp resetPassword onboarding(OnboardingStep?) lichessCallback(code:state:error:). Also `.traits: RouteTraits{feature, tab, access, presentation, topBar, hidesTabBar, allowsSwipeBack, title}`, `.webPath`, `.name`; `LinkRouter(config:).target(String|URL) -> LinkTarget? {route, web, external}`.

TOP BAR (RCDesign): View modifiers topBarTitle(_:), topBarTrailing { }, topBarBack(label:action:), topBarHidden(_:). Components: RCTopBar(.back(label:action:) | .brand(logo:action:), title:, ground:) { trailing }, RCAccountButton, RCAccountPicture, RCTabBar, RCNavRail.

SERVICES: AppServices(config:api:session:prefs:realtime:engine:sounds:haptics:outbox:analytics:clock:push:system:); every argument has a default. Wire real ones in ReplayChess/App/Composition.swift.
- APIClientProtocol: send<V>(APIRequest<V>) async throws(APIError) -> APIResponse<V>; value(_:); data(_: APIRequest<Data>); events(_: APIRequest<ServerSentEvent>) -> AsyncThrowingStream.
- APIRequest<Value>(_ method, _ path, query:body:access:idempotencyKey:cache:timeout:).
- AuthProviding: token(forceRefresh:), signedInStates(), signOut().
- SessionStoreProtocol: state {restoring, signedOut, signedIn}, me, loadError, refresh(), update{}, signOut(); isSignedIn, isMember, flag(_:).
- PreferencesStoreProtocol: value, device, sync, update{}, updateDevice{}, retrySync(). DevicePreferences {consent, coachConsentAt, haptics, planDeclinedBy}.
- RealtimeProtocol: status, hold(_:) -> RealtimeHold, events(Set<String>) -> AsyncStream<RealtimeEvent>, request(_:_:timeout:) async throws -> JSONValue, send(_:_:), reconnect().
- EngineProtocol (RCChess): newGame() async, search(EngineSearch) async throws -> [EngineLine], stop().
- SoundPlaying.prepare(), play(SoundCue, gain:); HapticsPlaying.play(HapticCue).
- OutboxProtocol: pendingCount, blockedBy, enqueue(OutboxEntry), flush(), receipts().
- AnalyticsProtocol: capture(_:_:), screen, identify, setConsent, report(_:context:).
- PushProtocol: permission, isRegistered, enable(), disable(), detach().
- SystemStatusProtocol: notice, updateRequired, refresh().
- ServerClock: nowMs, now; DeviceClock, FrozenClock.fixtures.
JSON: JSONDecoder.rc(), JSONEncoder.rc(), UnknownDecodable, JSONValue, Date(rcISO:).

SCRIPTS (export RC_AGENT=<name>): scripts/build.sh [--device|--mac]; scripts/test.sh [test...] | --ui [test...] | --mac [filter] | --package [targets]; scripts/run-sim.sh [--build --size --route --fixtures | --release]; scripts/screenshot.sh --route R --out F [--fixtures S|--live] [--dark --size phone|small|large|ipad --landscape --text --contrast --wait --zoom x,y,w,h]. RC_CONFIG=Release|Staging, RC_SIZE, RC_UDID.
Debug routes: app:account, app:paywall/<reason>, app:signIn, app:signUp, app:resetPassword, app:onboarding/<step>, app:maintenance, app:updateRequired, app:blockedPlayers, app:privacyChoices.
UI test identifiers: screen-<route.name>, tab-<home|play|train|learn|review>, topbar-back, topbar-brand, topbar-account.

### gaps

- All feature screens are UnbuiltScreen placeholders. `grep -rn UnbuiltScreen Sources/RCFeature*` lists them. None may be left at the store upload (ARCHITECTURE 5.4).
- Live mode has only Telemetry and PushCenter. API, session, preferences, realtime, engine, sounds, haptics, outbox and system status are still stand-ins, so a live launch ends at the unbuilt sign-in screen. Nothing was tested against the dev backend, and push registration was not run on a device or a server.
- Fixture mode gives only a built-in viewer chosen from the scenario name, plus the frozen clock. No fixture transport reads packages/native-fixtures yet. Its scenarios folder was still empty; project.yml already bundles it in Debug and leaves it out of the other configurations.
- The full UI suite was not rerun after the account sheet test was changed (8 of 9 passed in the full run, the ninth passed alone).
- Not run: the Staging configuration, any iOS version below 27.3, a real device, an unfolded phone, VoiceOver, the rail at the largest text size, and purchases (StoreKit only loaded the products).
- Sentry and PostHog have no keys in the xcconfig files, so both are off and neither was seen sending an event. DEVELOPMENT_TEAM is unset, so there is no signed build.
- Universal links need /.well-known/apple-app-site-association with the team id on both hosts. I did not check or add it. Custom scheme links are tested.
- The app icon is a placeholder, cut from mobile_icon_perfect.png and slightly soft at 1024 px. The brand mark is the web PNG as it is, so it is very faint on black in dark mode.
- On the iOS 27.3 simulator a sheet with a partial height floats about 8 pt away from the screen edges, although the design wants it attached to the bottom. Extending the background did not help. Full-height sheets are fine.
- Room for the tab bar is given back while the keyboard is open, but no screen has a text field yet, so this is untested.

### notesForOthers

- RCData and RCRealtime builders: add each real service in ReplayChess/App/Composition.swift, one line each. Once a transport reads the fixture scenarios, replace RCData/Debug/Fixtures.swift. The scenario folder is Bundle.main 'scenarios'.
- Session store builder: call push.detach() before the Clerk session ends. It removes the device on the server but keeps the person's wish for notifications.
- Auth builder: public screens for guests open with navigator.push(.legends), .openings or .tournaments() from the sign-in screen. For 'Not Now' at the plan step, insert user.ref with prefs.updateDevice { $0.planDeclinedBy.insert(ref) }; the shell then shows the tabs.
- RCDesign builder: SoundCue and HapticCue raw values must stay equal to RCSound and RCHaptic (a test in ReplayChessTests checks it). If partial sheets must touch the screen edges on current iOS, a custom bottom sheet component is needed.
- Everyone: rows of the account sheet call navigator.dismiss() before push(...). presentationDetents set inside a feature's screen do reach the sheet. The shell already adds the background, the top bar and safe area for both bars, so do not add them again.
- Everyone: run scripts/generate.sh after adding a file to ReplayChess/ or the app test folders. Files inside Packages/ReplayKit do not need it.
- screenshot.sh --landscape turns the device through a UI test, because iPadOS refuses to let an app rotate itself. One such shot took about 80 s.
- Store risk to decide: pages of our site without a native screen open in the in-app browser, and that website shows a Pricing link and '$5 a month' (seen on its 404 page). ARCHITECTURE 5.4 allows no price or link to the website in the app.
- I released my simulator and deleted my build folder dd/ios-project, so the first build after this starts from zero. Nothing was committed.

