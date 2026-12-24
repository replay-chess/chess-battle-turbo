import Foundation
import RCChess
import RCData

// What the game screen shows, derived from the open game (port of packages/game-core/src/client/viewState.ts, in the same
// order). It holds codes and numbers, no words: the copy is the game feature's.

/// The 55 designed states of the game screen. The raw value is the name in the golden transcripts.
public enum GameScreenState: String, Hashable, Sendable, CaseIterable {
    case loading, waiting, study
    case studyLast5 = "study_last5"
    case studyReconnect = "study_reconnect"
    case abort
    case rematchStudy = "rematch_study"
    case rematchFirst = "rematch_first"
    case rematchYour = "rematch_your"
    case yourMove = "your_move"
    case theirMove = "their_move"
    case premove
    case premoveCancelled = "premove_cancelled"
    case check, illegal, promotion, rejected
    case lowTime = "low_time"
    case viewing
    case drawSent = "draw_sent"
    case drawReceived = "draw_received"
    case drawDeclined = "draw_declined"
    case resignConfirm = "resign_confirm"
    case reconnecting, reconnected
    case opponentDisconnected = "opp_disconnected"
    case opponentReconnected = "opp_reconnected"
    case bot, tournament
    case alreadyEnded = "already_ended"
    case serverError = "server_error"
    case spectate
    case overCheckmateWin = "over_checkmate_win"
    case overCheckmateLoss = "over_checkmate_loss"
    case overResignWin = "over_resign_win"
    case overResignLoss = "over_resign_loss"
    case overTimeoutWin = "over_timeout_win"
    case overTimeoutLoss = "over_timeout_loss"
    case overTimeoutInsufficient = "over_timeout_insufficient"
    case overStalemate = "over_stalemate"
    case overThreefold = "over_threefold"
    case overFifty = "over_fifty"
    case overInsufficient = "over_insufficient"
    case overAgreement = "over_agreement"
    case overAbandoned = "over_abandoned"
    case overAborted = "over_aborted"
    case overAnalysing = "over_analysing"
    case overLegend = "over_legend"
    case overTournament = "over_tournament"
    case overGuest = "over_guest"
    case overSpectator = "over_spectator"
    case overRematchSent = "over_rematch_sent"
    case overRematchReceived = "over_rematch_received"
    case overRematchDeclined = "over_rematch_declined"
    case overRematchExpired = "over_rematch_expired"

    /// Drawn in the design, but shown by other parts of the screen: `derive` never returns them.
    public static let unlit: Set<GameScreenState> = [.tournament, .overAnalysing, .overLegend, .overTournament, .overGuest]
}

public struct GameViewState: Hashable, Sendable {
    public enum Modifier: String, Hashable, Sendable {
        case check, premove
        case lowTime = "low_time"
        case viewing, promotion
        case drawReceived = "draw_received"
        case drawSent = "draw_sent"
        case reconnecting
        case opponentDisconnected = "opp_disconnected"
        case resignConfirm = "resign_confirm"
        case restarting, frozen
        case studyLast5 = "study_last5"
        case flashBackToLive = "flash_back_to_live"
        case outbox
    }

    /// The one area under the board that explains the moment.
    public enum Zone: String, Hashable, Sendable {
        case none = ""
        case loading, waiting, study, coach, viewing
        case reconnect
        case opponentAway = "disc"
        case abort
        case error, ended
        case spectating = "spect"
        case result
    }

    /// Which buttons the action row holds.
    public enum Actions: String, Hashable, Sendable {
        case online, bot, abort
        case spectating = "spect"
        case study, waiting, disabled, over, none
    }

    public enum OfferBar: String, Hashable, Sendable {
        case draw
        case rematchIn = "rematch_in"
        case rematchOut = "rematch_out"
    }

    public enum BarState: String, Hashable, Sendable {
        case idle = ""
        case skeleton = "skel"
        case waiting, thinking, reconnecting, disconnected, ready
    }

    /// The small line under a player's name.
    public enum SubLine: String, Hashable, Sendable {
        case yourMove = "your_move"
        case yourMoveClockNotStarted = "your_move_clock_not_started"
        case clockNotStarted = "clock_not_started"
        case clockStartsAfterYourMove = "clock_starts_after_your_move"
        case studyLocked = "study_locked"
        case study
        case rematchStudyLocked = "rematch_study_locked"
        case rematchStudy = "rematch_study"
        case premoveQueued = "premove_queued"
        case check, promote
        case lowTime = "low_time"
        case notJoined = "not_joined"
        case joinedNotConnected = "joined_not_connected"
        case disconnected, ready, thinking
    }

    public enum Tag: String, Hashable, Sendable {
        case won = "WON"
        case lost = "LOST"
        case draw = "DRAW"
    }

    public struct Bar: Hashable, Sendable {
        public var side: Side
        public var state: BarState
        public var sub: SubLine?
        /// How many points of material this side is ahead, else 0.
        public var material: Int
        public var tag: Tag?
        public var online: Bool
    }

    public enum Status: Hashable, Sendable {
        case selectionHint(square: Square)
        case firstMoveNote
        case rematchYourNote(side: Side)
        case check
        case choosePiece
        case promotionCancelled(square: Square)

        /// The web's code of this line.
        public var code: String {
            switch self {
            case .selectionHint: "selection_hint"
            case .firstMoveNote: "first_move_note"
            case .rematchYourNote: "rematch_your_note"
            case .check: "check"
            case .choosePiece: "choose_piece"
            case .promotionCancelled: "promotion_cancelled"
            }
        }
    }

    public struct Countdown: Hashable, Sendable {
        public enum Kind: String, Hashable, Sendable {
            case study
            case firstMove = "first_move"
            case reconnect, grace, rematch
        }
        public var kind: Kind
        /// Server time, except `reconnect`: device time.
        public var endsAt: Milliseconds
    }

    public struct Result: Hashable, Sendable {
        public enum Kind: String, Hashable, Sendable { case win, loss, draw, neutral }
        public enum Aborter: String, Hashable, Sendable {
            case you, opponent, timeout
            case noShow = "no_show"
            case stale
        }
        public var kind: Kind
        /// Nil: a way to end that this build does not know.
        public var method: EndMethod?
        public var winner: Side?
        public var ply: Int
        /// The number of the last move ("move 17").
        public var moveNumber: Int
        /// No move was made in this game, so the lines say "before the first move".
        public var beforeFirstMove: Bool
        public var abortedBy: Aborter?
        public var spectator: Bool
    }

    public struct Ghost: Hashable, Sendable {
        public enum Kind: String, Hashable, Sendable { case outbox, premove }
        public var squares: SquarePair
        public var kind: Kind
    }

    public struct Badge: Hashable, Sendable {
        public enum Kind: String, Hashable, Sendable { case mate, win, flag, draw }
        public var square: Square
        public var kind: Kind
    }

    public struct Board: Hashable, Sendable {
        public enum Input: String, Hashable, Sendable { case move, premove, none }
        /// The position to draw: the viewed one while the viewer browses.
        public var fen: String
        public var orientation: Side
        public var lastMove: SquarePair?
        public var checkSquare: Square?
        public var dimmed: Bool
        public var ghost: Ghost?
        public var badges: [Badge]
        /// What a drag on the board does now.
        public var input: Input
    }

    public struct DrawButton: Hashable, Sendable {
        /// True: "Draw offered".
        public var sent: Bool
        public var disabled: Bool
    }

    public var primary: GameScreenState
    public var modifiers: Set<Modifier>
    public var zone: Zone
    public var actions: Actions
    public var bar: OfferBar?
    public var toast: GameToast?
    public var status: Status?
    public var me: Bar
    public var opponent: Bar
    public var countdown: Countdown?
    /// The side whose clock runs.
    public var tick: Side?
    public var result: Result?
    public var board: Board
    public var draw: DrawButton
}

/// A server restart as the player sees it.
public enum RestartStage: String, Hashable, Sendable {
    case none
    /// The server said when; the game still runs.
    case announced
    /// The clocks stand still. Nothing may count down now.
    case paused
}

extension ClientGame {
    public func restartStage(serverNow: Milliseconds) -> RestartStage {
        if restartingAt == nil, state.frozen == nil { return .none }
        guard let at = restartingAt, !isConnectionDown, state.frozen == nil, at > serverNow else { return .paused }
        return .announced
    }

    /// "move 17": the number of the move that made an absolute ply.
    public static func moveNumber(ofPly ply: Int) -> Int { (max(1, ply) - 1) / 2 + 1 }

    public func viewState(serverNow: Milliseconds) -> GameViewState {
        let s = state
        let me = s.mySide ?? .white  // a spectator sees White at the bottom
        let player = s.mySide != nil
        let opp = me.opposite
        let moves = s.moveList
        let plies = moves.count
        let connDown = isConnectionDown
        let isBot = s.mode == .bot
        let myTurn = player && (s.phase == .firstMove ? s.firstMove?.side == me : s.phase == .playing && s.turn == me)
        let code = toast?.code
        // A restart froze the game: both players see that, never "opponent disconnected" with a countdown that stands.
        let restartHold = player && !isBot && s.phase == .playing && s.frozen != nil

        var mods: Set<GameViewState.Modifier> = []
        if s.inCheck, s.phase != .ended { mods.insert(.check) }
        if premove != nil { mods.insert(.premove) }
        if view != nil { mods.insert(.viewing) }
        if flashBackToLive { mods.insert(.flashBackToLive) }
        if promotion != nil { mods.insert(.promotion) }
        if resignOpen { mods.insert(.resignConfirm) }
        if connDown { mods.insert(.reconnecting) }
        if outbox != nil { mods.insert(.outbox) }
        if restartingAt != nil { mods.insert(.restarting) }
        if s.frozen != nil { mods.insert(.frozen) }
        if let offer = s.drawOffer, player { mods.insert(offer.by == me ? .drawSent : .drawReceived) }
        if player, s.phase == .playing, !s.players[opp].online, !restartHold { mods.insert(.opponentDisconnected) }
        let myClock = s.tc == nil ? Milliseconds.max : s.clocks.remaining(me, at: serverNow)
        if player, s.phase == .playing, s.clocks.run == me, myClock < GameTiming.lowTime { mods.insert(.lowTime) }
        let studyLeft = s.study.map { $0.endsAt - serverNow } ?? .max
        if s.phase == .study, studyLeft <= GameTiming.studyLast { mods.insert(.studyLast5) }

        // MARK: primary
        let primary: GameScreenState =
            if !joined { .loading }
            else if !player { s.phase == .ended ? .overSpectator : .spectate }
            else if serverError { .serverError }
            else if s.phase == .ended {
                if alreadyEnded { .alreadyEnded }
                else if code == .rematchDeclined { .overRematchDeclined }
                else if code == .rematchExpired { .overRematchExpired }
                else if let offer = s.rematch { offer.by == me ? .overRematchSent : .overRematchReceived }
                else if let result = s.result { Self.overState(result, me: me) }
                else { .alreadyEnded }
            }
            else if s.phase == .waiting { .waiting }
            else if connDown { s.phase == .study ? .studyReconnect : .reconnecting }
            else if restartHold { .reconnecting }
            else if s.phase == .study {
                s.rematchOf != nil ? .rematchStudy : studyLeft <= GameTiming.studyLast ? .studyLast5 : .study
            }
            else if s.phase == .firstMove {
                if s.rematchOf != nil { s.firstMove?.side == me ? (plies >= 1 ? .rematchYour : .abort) : .rematchFirst }
                else if promotion != nil { .promotion }
                else if code == .illegal { .illegal }
                else if code == .rejected { .rejected }
                else { s.firstMove?.side == me ? .abort : .theirMove }
            }
            else if promotion != nil { .promotion }
            else if resignOpen { .resignConfirm }
            else if code == .illegal { .illegal }
            else if code == .rejected { .rejected }
            else if code == .premoveCancelled { .premoveCancelled }
            else if premove != nil { .premove }
            else if let offer = s.drawOffer { offer.by == me ? .drawSent : .drawReceived }
            else if code == .drawDeclined { .drawDeclined }
            else if code == .reconnected { .reconnected }
            else if !isBot, !s.players[opp].online { .opponentDisconnected }
            else if code == .opponentReconnected { .opponentReconnected }
            else if view != nil { .viewing }
            else if isBot { .bot }
            else if myTurn, s.inCheck { .check }
            else if mods.contains(.lowTime) { .lowTime }
            else { myTurn ? .yourMove : .theirMove }

        // MARK: zone
        let away = player && s.phase == .playing && !isBot && !s.players[opp].online
        let zone: GameViewState.Zone =
            if primary == .loading { .loading }
            else if primary == .alreadyEnded { .ended }
            else if s.phase == .ended { .result }
            else if serverError { .error }
            else if (connDown && s.phase != .study) || restartHold { .reconnect }
            else if away, s.players[opp].graceEndsAt != nil { .opponentAway }
            else if view != nil { .viewing }
            else if s.phase == .waiting { .waiting }
            else if s.phase == .study { .study }
            else if s.phase == .firstMove { .abort }
            else if !player { .spectating }
            else if isBot { .coach }
            else { .none }

        // MARK: actions
        let actions: GameViewState.Actions =
            if primary == .loading { .disabled }
            else if primary == .alreadyEnded { .none }
            else if s.phase == .ended { .over }
            else if !player { .spectating }
            else if s.phase == .waiting { .waiting }
            else if s.phase == .study { .study }
            else if s.phase == .firstMove { s.firstMove?.side == me ? .abort : .disabled }
            else if isBot { .bot }
            else { .online }

        // MARK: offer bar
        var bar: GameViewState.OfferBar?
        if player, s.phase == .playing, let offer = s.drawOffer, offer.by != me { bar = .draw }
        if player, s.phase == .ended, let offer = s.rematch { bar = offer.by == me ? .rematchOut : .rematchIn }

        // MARK: toast
        var shownToast = toast
        if primary == .studyReconnect { shownToast = GameToast(.studyReconnect, at: 0) }
        // "martin_k accepted. Colours swapped." stays for the player who offered until the first move; the one who accepted
        // knows. A pair-cap note waits behind it.
        let rematchOpening =
            primary == .rematchStudy || (player && s.phase == .firstMove && s.rematchOf != nil && plies == 0 && !connDown)
        if rematchOpening, shownToast == nil || shownToast?.code == .pairCap, !acceptedRematch {
            shownToast = GameToast(.rematchAccepted, at: 0, .init(side: me))
        }

        // MARK: status line
        var status: GameViewState.Status?
        if s.phase == .firstMove, player { status = primary == .rematchYour ? .rematchYourNote(side: me) : .firstMoveNote }
        if promotion != nil { status = .choosePiece }
        else if let square = promotionCancelled { status = .promotionCancelled(square: square) }
        else if myTurn, s.inCheck, s.phase == .playing { status = .check }
        else if let square = selected, myTurn, s.phase == .playing { status = .selectionHint(square: square) }

        // MARK: countdown
        var countdown: GameViewState.Countdown?
        if s.phase == .study, let study = s.study {
            countdown = .init(kind: .study, endsAt: study.endsAt)
        } else if s.phase == .firstMove, let first = s.firstMove {
            countdown = .init(kind: .firstMove, endsAt: first.deadlineAt)
        } else if zone == .reconnect, let since = disconnectedAt, restartingAt == nil, !restartHold {
            countdown = .init(kind: .reconnect, endsAt: since + GameTiming.grace)
        } else if zone == .opponentAway, let ends = s.players[opp].graceEndsAt {
            countdown = .init(kind: .grace, endsAt: ends)
        } else if bar == .rematchIn, let offer = s.rematch {
            countdown = .init(kind: .rematch, endsAt: offer.expiresAt)
        }

        let context = BarContext(
            me: me, player: player, connDown: connDown, restartHold: restartHold, plies: plies, loading: primary == .loading,
            lowTime: mods.contains(.lowTime), material: ChessRules.material(s.fen))
        let ownBar = playerBar(me, context)
        let opponentBar = playerBar(opp, context)

        // MARK: board
        let shownPly = view.map { $0 - s.startPly } ?? plies
        let last = shownPly > 0 && shownPly <= plies ? GameRules.parse(moves[shownPly - 1])?.squares : nil
        let ghost: GameViewState.Ghost? =
            if let move = outbox, let squares = GameRules.parse(move.uci)?.squares { .init(squares: squares, kind: .outbox) }
            else if let premove { .init(squares: premove.squares, kind: .premove) }
            else { nil }
        var input = GameViewState.Board.Input.none
        if player, joined, view == nil, s.frozen == nil, pending == nil {
            if myTurn, s.phase == .playing || s.phase == .firstMove { input = .move }
            else if s.phase == .playing, !isBot { input = .premove }
        }
        if isBot, let bot, bot.thinking || bot.otherWindow || bot.engineError { input = .none }

        return GameViewState(
            primary: primary, modifiers: mods, zone: zone, actions: actions, bar: bar, toast: shownToast, status: status,
            me: ownBar, opponent: opponentBar, countdown: countdown, tick: s.phase == .playing ? s.clocks.run : nil,
            result: resultView(me: me, player: player),
            board: .init(
                fen: view == nil ? s.fen : GameRules.fen(startFen: s.startFen, moves: Array(moves.prefix(max(0, shownPly)))) ?? s.fen,
                orientation: me, lastMove: last,
                checkSquare: view == nil && s.inCheck ? GameRules.kingSquare(fen: s.fen, s.turn) : nil,
                dimmed: s.phase == .waiting, ghost: ghost, badges: badges(), input: input),
            draw: .init(
                sent: s.drawOffer?.by == me,
                disabled: !player || s.phase != .playing || s.drawOffer?.by == me || s.startPly + plies < s.canOfferAtPly[me]
                    || (isBot && plies < 2)))
    }

    private static func overState(_ r: GameResult, me: Side) -> GameScreenState {
        let won = r.winner == me
        return switch r.method {
        case .checkmate: won ? .overCheckmateWin : .overCheckmateLoss
        case .resignation: won ? .overResignWin : .overResignLoss
        case .timeout: won ? .overTimeoutWin : .overTimeoutLoss
        case .timeoutVsInsufficient: .overTimeoutInsufficient
        case .stalemate: .overStalemate
        case .threefold: .overThreefold
        case .fiftyMove: .overFifty
        case .insufficientMaterial: .overInsufficient
        case .agreement: .overAgreement
        case .abandoned: .overAbandoned
        case .aborted: .overAborted
        // A way to end that this build does not know: the card shows who won, from `result`.
        case nil: .alreadyEnded
        }
    }

    private func resultView(me: Side, player: Bool) -> GameViewState.Result? {
        guard state.phase == .ended, let r = state.result else { return nil }
        let aborter: GameViewState.Result.Aborter? =
            if r.method != .aborted { nil }
            else {
                switch r.abortedBy {
                case nil, .unknown: nil
                case .stale: .stale
                case .timeout: .timeout
                case .noShow: .noShow
                case .white: me == .white ? .you : .opponent
                case .black: me == .black ? .you : .opponent
                }
            }
        return .init(
            kind: !player || r.method == .aborted ? .neutral : r.winner == nil ? .draw : r.winner == me ? .win : .loss,
            method: r.method, winner: r.winner, ply: r.ply, moveNumber: Self.moveNumber(ofPly: r.ply),
            beforeFirstMove: r.ply <= state.startPly, abortedBy: aborter, spectator: !player)
    }

    private struct BarContext {
        var me: Side
        var player, connDown, restartHold: Bool
        var plies: Int
        var loading, lowTime: Bool
        var material: ChessRules.Material
    }

    private func playerBar(_ side: Side, _ c: BarContext) -> GameViewState.Bar {
        let s = state
        let mine = c.player && side == c.me
        let p = s.players[side]
        var bar = GameViewState.BarState.idle
        var sub: GameViewState.SubLine?
        if c.loading {
            bar = .skeleton
        } else if s.phase == .waiting, !p.online, !mine {
            bar = .waiting
            // A friend who took the seat through the link (the game has its cancel time) but is not here yet.
            sub = p.ref != nil && s.staleAt != nil ? .joinedNotConnected : .notJoined
        } else if (mine && c.connDown) || (!mine && c.restartHold && !p.online) {
            bar = .reconnecting
        } else if !mine, s.phase == .playing, !p.online {
            bar = .disconnected
            sub = .disconnected
        } else if s.phase == .study {
            if p.ready == true {
                bar = .ready
                sub = .ready
            } else {
                sub = s.rematchOf != nil ? (mine ? .rematchStudyLocked : .rematchStudy) : mine ? .studyLocked : .study
            }
        } else if s.phase == .firstMove {
            let toMove = s.firstMove?.side == side
            if mine { sub = toMove ? .yourMoveClockNotStarted : .clockNotStarted }
            else if toMove { bar = .thinking }
            else { sub = c.plies >= 1 ? .clockStartsAfterYourMove : .clockNotStarted }
        } else if s.phase == .playing {
            let toMove = s.turn == side
            if mine {
                if premove != nil { sub = .premoveQueued }
                else if toMove, s.inCheck { sub = .check }
                else if promotion != nil { sub = .promote }
                else if toMove { sub = c.lowTime ? .lowTime : .yourMove }
            } else if toMove {
                bar = s.mode == .bot && bot?.thinking != true ? .idle : .thinking
            }
        }
        let tag: GameViewState.Tag? =
            if s.phase == .ended, let r = s.result, r.method != .aborted {
                r.winner == nil ? .draw : r.winner == side ? .won : .lost
            } else { nil }
        return .init(
            side: side, state: bar, sub: sub, material: c.material.ahead == side ? c.material.difference : 0, tag: tag, online: p.online)
    }

    /// The marks on the kings of a finished game.
    private func badges() -> [GameViewState.Badge] {
        guard state.phase == .ended, let r = state.result, view == nil else { return [] }
        func king(_ side: Side) -> Square? { GameRules.kingSquare(fen: state.fen, side) }
        var out: [GameViewState.Badge] = []
        switch (r.method, r.winner) {
        case (.checkmate?, let winner?):
            if let sq = king(winner.opposite) { out.append(.init(square: sq, kind: .mate)) }
            if let sq = king(winner) { out.append(.init(square: sq, kind: .win)) }
        case (.resignation?, let winner?):
            if let sq = king(winner.opposite) { out.append(.init(square: sq, kind: .flag)) }
        case (.aborted?, _): break
        case (_, nil):
            for side in [Side.white, .black] { if let sq = king(side) { out.append(.init(square: sq, kind: .draw)) } }
        default: break
        }
        return out
    }
}
