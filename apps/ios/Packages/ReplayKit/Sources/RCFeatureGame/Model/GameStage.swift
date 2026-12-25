import Foundation
import Observation
import RCBoard
import RCChess
import RCData
import RCRealtime
import SwiftUI

/// One open game on the screen: the controller that runs it, and everything around it that is not the game itself.
@MainActor
@Observable
final class GameStage {
    enum Sheet: String, Identifiable {
        case moves, more, board, share, result, watch
        var id: String { rawValue }
    }

    enum Question: Identifiable, Equatable {
        case resign, leave, abort, restart
        var id: Self { self }
    }

    let ref: String
    let controller: any GameController
    let device: DeviceGameController?
    let live: LiveGameController?
    let legend: LegendGame?
    /// The game is saved on the server and gets a review.
    let isOnServer: Bool
    let positionSlug: String?
    let review: ReviewFollower
    @ObservationIgnored let services: AppServices
    @ObservationIgnored private let games: BotGames?
    @ObservationIgnored private let oldRatings: BySide<RatingChange>?
    /// Opens another game in place of this one.
    @ObservationIgnored var open: (String) -> Void = { _ in }

    var isFlipped = false
    /// After the end: the moves instead of the card.
    var isBrowsing = false
    var hasShownCard = false
    var sheet: Sheet?
    var question: Question?
    /// A line about the screen itself, such as "Moves are locked during the study phase".
    private(set) var note: String?
    /// A new challenge is on its way, and what went wrong with the last one.
    private(set) var isChallenging = false
    private(set) var challengeError: String?
    /// Counts the moments at which the picture changes although nothing happened: the last five seconds of the study time, ten
    /// seconds on the clock, the end of the rematch window.
    private(set) var moment = 0
    /// When the line broke, and from when on "Reload Game" is offered (the game's time).
    private(set) var disconnectedSince: Date?
    private(set) var reloadAt: Milliseconds?
    @ObservationIgnored private var alarm = LowTimeAlarm()
    @ObservationIgnored private var offset: Double?
    @ObservationIgnored private var follows: Task<Void, Never>?
    @ObservationIgnored private var hasAppeared = false

    static let reloadAfter: Milliseconds = 25_000
    static let rematchWindow: Milliseconds = 60_000
    private static let deliveryTime: Milliseconds = 4_000

    /// A live game, or one to watch.
    init(live detail: GameDetail<GameState>, services: AppServices) {
        let state = detail.snapshot.state
        let live = LiveGameController(state, pairCapped: detail.pairCapped, realtime: services.realtime) { [api = services.api] in
            let fresh: GameDetail<GameState> = try await api.value(.game(state.ref).reloading())
            return fresh.snapshot.state
        }
        self.live = live
        device = nil
        controller = live
        ref = state.ref
        legend = nil
        isOnServer = true
        positionSlug = detail.positionSlug
        games = nil
        oldRatings = detail.ratings.map { BySide(w: RatingChange($0.w), b: RatingChange($0.b)) }
        review = ReviewFollower(ref: state.ref, services: services)
        self.services = services
        live.onOutcome = { [weak self] in self?.happened($0) }
    }

    /// A game against the engine. `detail` is nil for a game that is on this device only.
    init?(device game: BotGameSnapshot, detail: GameDetail<GameState>?, games: BotGames, services: AppServices) {
        let base = detail?.snapshot.state ?? GameState(device: game, me: services.session.me)
        guard let device = DeviceGameController(base, snapshot: game, services: games.services) else { return nil }
        self.device = device
        live = nil
        controller = device
        ref = game.ref
        legend = detail?.snapshot.legend
        isOnServer = game.isOnServer
        positionSlug = detail?.positionSlug
        self.games = games
        oldRatings = nil
        review = ReviewFollower(ref: game.ref, services: services)
        self.services = services
        device.onEnd = { [weak self] in self?.sheet = nil }
    }

    #if DEBUG
        /// One moment of a game as a still picture: for tests that look at every state.
        init(still controller: any GameController, services: AppServices) {
            self.controller = controller
            (device, live, legend, games, oldRatings, positionSlug) = (nil, nil, nil, nil, nil, nil)
            ref = controller.game.state.ref
            isOnServer = true
            review = ReviewFollower(ref: ref, services: services)
            self.services = services
        }
    #endif

    // MARK: Facts

    var state: GameState { controller.game.state }
    var mySide: Side? { state.mySide }
    var playsAs: PlaysAs? { legend.flatMap { legend in mySide.map { PlaysAs(legend, side: $0) } } }
    var seats: Seats { Seats(state, playsAs: playsAs) }
    var isBot: Bool { device != nil }
    var hasCoach: Bool { services.session.flag("coach") }
    var completed: GameCompleted? { games?.completed[ref] }
    /// The half-moves of this game, without those before its start position.
    var plies: Int { state.moveList.count }
    var sans: [String] { SanCache.sans(state) }
    /// How many moves the member made.
    var myMoves: Int {
        guard let me = mySide else { return 0 }
        let first = FEN.sideToMove(state.startFen)
        return first == me ? (plies + 1) / 2 : plies / 2
    }
    /// Aborted games, games of others and games on this phone only have none.
    var canHaveReview: Bool { isOnServer && mySide != nil && state.result?.method != .aborted }

    var wasEndedRecently: Bool {
        _ = moment
        guard let at = state.result?.endedAt else { return false }
        return controller.serverNow - at < Self.rematchWindow
    }

    var overModel: GameOverModel {
        GameOverModel(review.facts, plies: plies, isFresh: wasEndedRecently)
    }

    /// The game is over here, but the server could not be told yet.
    var isSavedOffline: Bool {
        _ = moment
        guard let device, isOnServer, completed == nil, device.endedHere, let at = state.result?.endedAt else { return false }
        return controller.serverNow - at >= Self.deliveryTime
    }

    /// The rating before and after, for the member's side.
    var ratingLine: String? {
        guard let side = mySide, state.result?.method != .aborted, let change = (live?.report?.ratings ?? oldRatings)?[side] else { return nil }
        return GameCopy.ratingLine(
            pool: change.pool, before: change.before, after: change.after, delta: change.delta, isProvisional: change.provisional)
    }

    /// Too early to resign: the game does not count yet.
    func canAbort(_ view: GameViewState) -> Bool { view.actions == .abort || device?.bot.game.canAbort == true }

    var reveal: LegendReveal? { completed?.legend ?? legend?.reveal }
    var comparison: LegendSummary? { review.facts?.comparison ?? completed?.comparison }

    // MARK: Life

    func appear(open: @escaping (String) -> Void) {
        self.open = open
        guard !hasAppeared else { return }
        hasAppeared = true
        services.sounds.prepare()
        live?.attach()
        device?.start()
        followReview()
    }

    func disappear() {
        guard hasAppeared else { return }
        hasAppeared = false
        live?.detach()
        device?.stop()
        follows?.cancel()
        follows = nil
    }

    func setActive(_ isActive: Bool) {
        device?.setHidden(!isActive)
        if isActive {
            moment += 1
            if live != nil, state.mySide != nil { services.realtime.reconnect() }
        }
    }

    func networkReturned() {
        device?.bot.connectionReturned()
        if state.phase == .ended { followReview() }
    }

    private func happened(_ outcome: LiveGameController.Outcome) {
        switch outcome {
        case .open(let ref): open(ref)
        case .ended: Task { [api = services.api, ref] in await api.markStale(["/api/games/\(ref)", "/api/me/games", "/api/home", "/api/play/"]) }
        case .ratingsChanged:
            Task { [services] in
                await services.api.markStale(["/api/me", "/api/home", "/api/play/"])
                try? await services.session.refresh()
            }
        }
    }

    /// Asks about the review as soon as there can be one.
    func followReview() {
        guard follows == nil, hasAppeared, isOnServer, state.phase == .ended, mySide != nil, state.result?.method != .aborted,
            plies >= GameOverModel.minimumPlies || legend != nil
        else { return }
        if let first = live?.report?.review, first.status == .queued {
            review.seed(ReviewFacts(.queued, etaSec: first.etaSec.map { Int($0) }, totalPlies: plies))
        }
        let isExpected = wasEndedRecently && plies >= GameOverModel.minimumPlies
        follows = Task { [weak self] in
            await self?.review.follow(isExpected: isExpected)
            self?.follows = nil
        }
    }

    func completionArrived() {
        guard let completed else { return }
        review.seed(ReviewFacts(completed.analysis.status, etaSec: completed.analysis.etaSec, totalPlies: plies, comparison: completed.comparison))
        followReview()
    }

    // MARK: What changes

    /// Sounds, haptics and spoken words for a change of the game.
    func changed(from old: ClientGame, to new: ClientGame) {
        let ended = new.state.phase == .ended && old.state.phase != .ended ? result(controller.view) : nil
        play(GameFeedback(from: old, to: new, seats: seats, ended: ended))
        if new.isConnectionDown, disconnectedSince == nil {
            disconnectedSince = .now
            reloadAt = controller.serverNow + Self.reloadAfter
        }
        if !new.isConnectionDown, disconnectedSince != nil {
            disconnectedSince = nil
            reloadAt = nil
        }
        if new.state.phase == .ended, old.state.phase != .ended {
            question = nil
            if sheet != .board { sheet = nil }
            isBrowsing = false
            followReview()
        }
        if new.state.moves != old.state.moves { note = nil }
        checkLowTime()
    }

    func play(_ feedback: GameFeedback) {
        for sound in feedback.sounds { services.sounds.play(sound.cue, gain: sound.gain) }
        for haptic in feedback.haptics { services.haptics.play(haptic) }
        say(feedback.spoken.joined(separator: " "), isUrgent: feedback.isUrgent)
    }

    private func say(_ text: String, isUrgent: Bool = false) {
        guard !text.isEmpty else { return }
        var words = AttributedString(text)
        words.accessibilitySpeechAnnouncementPriority = isUrgent ? .high : .default
        AccessibilityNotification.Announcement(words).post()
    }

    private func checkLowTime() {
        guard let me = mySide, state.tc != nil, state.phase == .playing else { return }
        let left = state.clocks.remaining(me, at: controller.serverNow)
        guard alarm.rings(left, isRunning: state.clocks.run == me && state.frozen == nil) else { return }
        services.sounds.play(.tenSeconds)
        services.haptics.play(.lowTime)
        say(GameSpeech.lowTime, isUrgent: true)
    }

    func show(_ note: String) {
        self.note = note
        say(note)
    }

    func clearNote() { note = nil }

    // MARK: Time

    /// The device's time for a moment of the clock that runs the game. It stays the same from one picture to the next.
    func date(_ time: Milliseconds) -> Date {
        let fresh = Date.now.timeIntervalSince1970 * 1000 - Double(controller.serverNow)
        if offset.map({ abs($0 - fresh) > 40 }) ?? true { offset = fresh }
        return Date(timeIntervalSince1970: (Double(time) + (offset ?? fresh)) / 1000)
    }

    /// The next moment that changes the picture, in the game's time.
    var nextMoment: Milliseconds? {
        _ = moment
        let game = controller.game, now = controller.serverNow
        var all: [Milliseconds] = []
        if let study = game.state.study, game.state.phase == .study { all += [study.endsAt - GameTiming.studyLast, study.endsAt] }
        if let me = mySide, game.state.phase == .playing, game.state.clocks.run == me, game.state.tc != nil, let flag = game.state.clocks.flagTime {
            all.append(flag - GameTiming.lowTime + 5)
        }
        if let at = game.restartingAt { all.append(at) }
        if game.state.phase == .ended, let at = game.state.result?.endedAt { all += [at + Self.deliveryTime, at + Self.rematchWindow] }
        if let reloadAt { all.append(reloadAt) }
        return all.filter { $0 > now }.min()
    }

    /// Waits for the moments, one after the other. Start it again when `nextMoment` changes.
    func watchTime() async {
        while let next = nextMoment {
            try? await Task.sleep(for: .milliseconds(max(1, next - controller.serverNow)))
            if Task.isCancelled { return }
            moment += 1
            checkLowTime()
        }
    }

    var canReload: Bool {
        _ = moment
        return reloadAt.map { controller.serverNow >= $0 } ?? false
    }

    // MARK: What the person does

    func result(_ view: GameViewState) -> GameCopy.Result? {
        view.result.map { GameCopy.result($0, seats, state, lastMove: lastMoveText) }
    }

    private var lastMoveText: String? { sans.last.map { GameText.numbered($0, ply: state.absolutePly) } }

    func show(ply: Int?) { controller.act(.view(ply: ply)) }

    func step(_ by: Int) {
        let game = controller.game
        show(ply: (game.view ?? game.state.absolutePly) + by)
    }

    var canStepBack: Bool { (controller.game.view ?? state.absolutePly) > state.startPly }
    var canStepForward: Bool { controller.game.view != nil }

    func boardDid(_ event: BoardEvent) {
        switch event {
        case .move(let move):
            if move.promotion != nil { controller.act(.closePromotion(cancelled: false)) }
            controller.move(move)
        case .premove(let move): controller.premove(move.uci)
        case .premoveCancelled: controller.premove(nil)
        case .illegal(let from, let to): controller.act(.illegal(SquarePair(from: from, to: to)))
        case .locked: show(GameCopy.locked)
        case .selected(let square): controller.act(.select(square))
        case .promotionOpened(let move): controller.act(.openPromotion(SquarePair(from: move.from, to: move.to)))
        case .promotionCancelled: controller.act(.closePromotion(cancelled: true))
        }
    }

    // MARK: Games after this one

    /// The opponent is still here, and the server takes an offer.
    var canRematch: Bool {
        let s = state
        guard let me = s.mySide, live != nil, s.mode == .friend || s.mode == .online, s.phase == .ended, s.rematch == nil,
            let result = s.result, result.method != .aborted, !controller.game.rematchClosed
        else { return false }
        return wasEndedRecently && s.players[me.opposite].online
    }

    var canChallengeAgain: Bool {
        guard live != nil, mySide != nil, state.mode == .friend || state.mode == .online, state.rematch == nil else { return false }
        return state.result?.method != .aborted && !canRematch
    }

    /// Why a new challenge takes the place of the rematch.
    var rematchNote: String? {
        guard canChallengeAgain, state.phase == .ended else { return nil }
        if !wasEndedRecently { return "The rematch window has closed" }
        return state.result?.method == .abandoned ? nil : "\(seats.opponent) has left the game"
    }

    /// A new game from this one against the engine: the colours swapped, or the same again.
    func playAgain(_ kind: BotGameView.Creating, paywall: (PaywallReason) -> Void) async {
        guard let device, device.creating == nil, let me = mySide else { return }
        device.createError = nil
        let game = device.bot.game
        if !isOnServer {
            guard let games else { return }
            let ref = games.create(
                startFEN: game.startFEN, human: kind == .rematch ? me.opposite : me, botElo: state.bot?.elo, clock: game.clock)
            leave(for: ref)
            return
        }
        device.creating = kind
        defer { device.creating = nil }
        let tc = game.clock.map { ClockSeconds(initialSeconds: $0.initialSeconds, incrementSeconds: $0.incrementSeconds) }
        let reason: NewGame.Reason = kind == .rematch ? .rematch : .restart
        let body =
            legend.map { NewGame(mode: .legend, start: .legendPosition(slug: $0.slug), tc: tc, parentGameRef: ref, reason: reason) }
            ?? NewGame(start: .randomPosition, tc: tc, parentGameRef: ref, reason: reason)
        do {
            let created: CreatedGame<GameState> = try await services.api.value(.createGame(body))
            leave(for: created.game.state.ref)
        } catch {
            if let reason = error.paywallReason { paywall(reason) }
            device.createError = error
            // The server's game is not what this screen shows: take its state, so that the next try works.
            if !error.isConnectivity { await device.bot.refresh() }
        }
    }

    private func leave(for next: String) {
        let wasRunning = !(device?.bot.game.hasEnded ?? true)
        disappear()
        // The server gave up the running game for the new one; its journal must not come back.
        if wasRunning { games?.store.remove(ref) }
        open(next)
    }

    /// The hub or the queue that makes the next game like this one.
    var newGameRoute: AppRoute {
        let tc = timeControl
        let fromLegend = state.position != nil
        switch state.mode {
        case .online: return tc.map { .queue(QueueLink(timeControl: $0, position: fromLegend ? .legend : .start)) } ?? .play(PlayHubLink(tab: .online))
        case .friend: return .play(friendLink)
        case .tournament: return state.tournament.map { .tournament(slug: $0.slug) } ?? .tournaments()
        default: return .play(PlayHubLink(tab: legend != nil ? .legend : .bot, timeControl: tc))
        }
    }

    private var timeControl: TimeControl? { state.tc.flatMap { TimeControl(rawValue: $0.label) } }

    private var friendLink: PlayHubLink {
        PlayHubLink(
            tab: .friend, position: positionSlug, timeControl: timeControl, friendStart: positionSlug == nil ? .start : .legend,
            friendRated: state.rated)
    }

    /// A link with the same settings and swapped colours, for the same opponent. Nil: the hub has to ask, or it failed.
    func challengeAgain(isFreshLink: Bool = false) async -> AppRoute? {
        guard !isChallenging, let me = mySide else { return nil }
        challengeError = nil
        // A clock or a start that a link cannot have is chosen in the hub.
        guard let tc = timeControl, positionSlug != nil || state.startFen == FEN.initial else { return .play(friendLink) }
        isChallenging = true
        defer { isChallenging = false }
        let side = isFreshLink ? me : me.opposite
        let challenge = NewChallenge(
            start: positionSlug.map { .legend(slug: $0) } ?? .start, tc: tc, color: side == .white ? .white : .black, rated: state.rated,
            rematchOf: isFreshLink ? nil : ref)
        do {
            return .challenge(code: try await services.api.value(.createChallenge(challenge)).code)
        } catch {
            challengeError = GameCopy.challengeFailed
            return nil
        }
    }
}

extension RatingChange {
    init(_ r: GameDetail<GameState>.Rating) {
        self.init(pool: r.pool.rawValue, before: r.before, after: r.after, delta: r.delta, provisional: r.provisional)
    }
}

/// The moves of the open game in short notation. They are read several times for each picture and only ever grow.
@MainActor
enum SanCache {
    private static var last: (start: String, moves: String, sans: [String]) = ("", "", [])

    static func sans(_ state: GameState) -> [String] {
        if last.start == state.startFen, last.moves == state.moves { return last.sans }
        let sans = (try? ChessRules.replay(startFEN: state.startFen, moves: state.moveList))?.sans ?? []
        last = (state.startFen, state.moves, sans)
        return sans
    }

    /// The moves of the famous game before the start position.
    static func earlier(_ prefix: GamePrefix) -> [String] {
        prefix.sans.split(separator: " ").map(String.init)
    }
}
