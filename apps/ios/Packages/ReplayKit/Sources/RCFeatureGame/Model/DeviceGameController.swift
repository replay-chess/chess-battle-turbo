import Foundation
import Observation
import RCChess
import RCData
import RCRealtime

/// A game against the engine on this device, in the shape that the game screen knows from live games: `BotGame` has the
/// rules and the clocks, a `ClientGame` has what the person does on the screen.
@MainActor
@Observable
final class DeviceGameController: GameController {
    let bot: BotGame
    /// The server's copy: names, header, position. Moves and clocks come from `bot`.
    @ObservationIgnored private let base: GameState
    @ObservationIgnored private let time: BotGameTime
    private var screen: ClientGame
    /// A new game made from this one is on its way.
    var creating: BotGameView.Creating?
    var createError: APIError?
    /// The engine moved while an old move was on the board.
    private(set) var movedWhileViewing = false
    /// The game stood still while the app was out of sight.
    private(set) var wasPaused = false
    @ObservationIgnored var onEnd: () -> Void = {}

    init?(_ base: GameState, snapshot: BotGameSnapshot, services: BotGameServices) {
        guard let bot = BotGame(snapshot, services: services) else { return nil }
        self.bot = bot
        self.base = base
        time = services.time
        screen = ClientGame(base, joined: true, connection: .live, now: services.time.now(), bot: true)
        bot.onEvent = { [weak self] in self?.happened($0) }
    }

    var serverNow: Milliseconds { time.now() }
    /// The end came on this screen, not with the server's copy.
    var endedHere: Bool { bot.game.hasEnded && base.phase != .ended }

    var game: ClientGame {
        var game = screen
        _ = game.reduce(.replace(state, .local), now: serverNow)
        _ = game.reduce(.bot(view), now: serverNow)
        return game
    }

    private var view: BotGameView {
        var view = BotGameView()
        view.thinking = bot.isThinking
        view.hint = bot.hint.map { hint in
            .init(level: hint.level, text: hint.text, arrow: hint.arrow.map { SquarePair(from: $0.from, to: $0.to) })
        }
        view.engineError = bot.engineFailed
        view.otherWindow = bot.isInAnotherWindow
        view.creating = creating
        view.createError = createError
        view.clocksPending = bot.game.clock != nil && bot.game.moves.count < 2 && !bot.game.hasEnded
        return view
    }

    private var state: GameState {
        let local = bot.game
        var state = base
        state.moves = ChessRules.joinMoves(local.uciMoves)
        state.clocksMs = local.clocksAfterMoves
        state.fen = local.chess.fen
        state.turn = local.chess.turn
        state.inCheck = local.chess.isCheck
        state.clocks = clocks(of: local)
        state.firstMove = nil
        state.study = nil
        state.drawOffer = local.drawOfferPly.map { .init(by: local.human, ply: $0) }
        state.canOfferAtPly[local.human] = local.nextDrawOfferPly
        state.players.w.online = true
        state.players.b.online = true
        switch local.phase {
        case .study(let until):
            state.phase = .study
            state.study = StudyInfo(endsAt: until, ready: BySide(w: false, b: false))
        case .playing:
            state.phase = .playing
        case .ended(let end):
            state.phase = .ended
            // A game that was over before keeps the server's words, also those this build does not know.
            if base.phase != .ended {
                state.result = GameResult(
                    winner: end.winner, method: end.method, ply: end.ply, endedAt: end.at, abortedBy: end.abortedBy.map(AbortedBy.init))
            }
        }
        return state
    }

    /// In a pause they stand still, and the value too: one that moves with the time would draw the screen again and again.
    private func clocks(of local: LocalGame) -> Clocks {
        let now = serverNow, clocks = local.shown(at: now)
        guard local.isPaused else { return clocks }
        return Clocks(white: clocks.remaining(.white, at: now), black: clocks.remaining(.black, at: now), at: base.clocks.at)
    }

    // MARK: The screen

    func act(_ action: GameAction) {
        var game = game
        _ = game.reduce(action, now: serverNow)
        screen = game
        if case .view(nil) = action { movedWhileViewing = false }
    }

    func start() { bot.start() }
    func stop() { bot.stop() }

    func setHidden(_ hidden: Bool) {
        let game = bot.game
        if hidden, !game.hasEnded, game.clocks.run != nil || game.isStudying { wasPaused = true }
        bot.setHidden(hidden)
    }

    // MARK: The member

    func move(_ uci: String) {
        guard let move = UCIMove(uci) else { return }
        wasPaused = false
        createError = nil
        act(.clearToast)
        bot.play(move)
    }

    func premove(_ uci: String?) {}
    func ready() { bot.endStudy() }
    func abort() { bot.abort() }

    func resign() {
        act(.resignSheet(open: false))
        bot.resign()
    }

    func offerDraw() { bot.offerDraw() }
    func answerDraw(accept: Bool) {}
    func offerRematch() {}
    func answerRematch(accept: Bool) {}
    func cancelRematch() {}
    func reload() async { bot.retry() }

    private func happened(_ event: BotGameEvent) {
        switch event {
        case .moved(let move):
            guard screen.view != nil else { break }
            if move.side == bot.game.human { act(.view(ply: nil)) } else { movedWhileViewing = true }
        case .illegal(let from, let to): act(.illegal(SquarePair(from: from, to: to)))
        case .promotionNeeded: break
        case .tookBack(let text):
            act(.view(ply: nil))
            act(.toast(.tookBack, .init(text: text)))
        case .drawOffered: act(.toast(.engineDrawOffered, .init()))
        case .drawDeclined(let wait): act(.toast(.engineDeclinedDraw, .init(canOfferAtPly: bot.game.ply + wait)))
        case .drawTooSoon(let wait): act(.toast(.drawCooldown, .init(canOfferAtPly: bot.game.ply + wait)))
        case .hintShown: act(.clearToast)
        case .ended:
            act(.view(ply: nil))
            act(.resignSheet(open: false))
            act(.clearToast)
            onEnd()
        case .reloaded: act(.view(ply: nil))
        }
    }
}

extension GameState {
    /// A game that only this device knows.
    init(device game: BotGameSnapshot, me: Me?) {
        let now = BotGameTime.device.now()
        let elo = game.botElo ?? BotLadder.fallbackElo
        let name = "Engine \(elo)"
        let user = GamePlayer(
            ref: me?.user.ref, displayName: me?.user.name ?? "You", initials: GameText.initials(me?.user.name ?? "You"), avatarUrl: me?.user.avatarUrl,
            isBot: false)
        let engine = GamePlayer(ref: nil, displayName: name, initials: "E", avatarUrl: nil, rating: elo, isBot: true)
        let chess = (try? Chess(fen: game.startFEN)) ?? Chess()
        let start = (game.clock?.initialSeconds ?? 0) * 1000
        self.init(
            ref: game.ref, serverNow: now, mode: .bot, timeClass: GameSpeed.of(game.clock),
            tc: game.clock.map { .init(initialMs: $0.initialSeconds * 1000, incrementMs: $0.incrementSeconds * 1000, label: $0.label) },
            header: .init(left: "", right: GameCopy.botTitle(name)), startFen: game.startFEN, startPly: FEN.startPly(game.startFEN),
            fen: game.startFEN, turn: chess.turn, inCheck: chess.isCheck, phase: .playing, clocks: Clocks.initial(start, at: now),
            players: game.human == .white ? BySide(w: user, b: engine) : BySide(w: engine, b: user),
            you: .init(role: .player, color: game.human), bot: .init(elo: elo, name: name))
    }
}
