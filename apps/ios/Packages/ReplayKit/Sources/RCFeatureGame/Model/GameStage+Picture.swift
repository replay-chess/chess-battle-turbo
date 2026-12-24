import Foundation
import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime

// What the parts of the stage show, computed from the game.
extension GameStage {
    var title: String {
        guard let legend else { return GameCopy.title(state) }
        return LegendCopy.title(legend, position: state.position?.name)
    }

    var earlierMoves: [RCMoveItem] {
        let prefix = state.prefix
        return RCMoveItem.list(SanCache.earlier(prefix), startPly: (prefix.startMoveNo - 1) * 2 + (prefix.startsBlack ? 1 : 0))
    }

    func orientation(_ view: GameViewState, whiteBelow: Bool) -> Side {
        let below = whiteBelow ? .white : view.board.orientation
        return isFlipped ? below.opposite : below
    }

    // MARK: Board

    func board(_ game: ClientGame, _ view: GameViewState, premoves: Bool, whiteBelow: Bool) -> BoardModel {
        let board = view.board
        var model = BoardModel(fen: board.fen, orientation: orientation(view, whiteBelow: whiteBelow))
        model.lastMove = board.lastMove.map { UCIMove(from: $0.from, to: $0.to, promotion: nil) }
        model.check = board.checkSquare
        model.isDimmed = board.dimmed
        if let ghost = board.ghost {
            switch ghost.kind {
            case .premove: model.premoves = [UCIMove(from: ghost.squares.from, to: ghost.squares.to, promotion: nil)]
            case .outbox:
                if let piece = FEN.pieces(board.fen)[ghost.squares.from] { model.ghosts = [BoardGhost(piece, on: ghost.squares.to)] }
            }
        }
        for badge in board.badges { model.badges[badge.square] = .end(badge.boardBadge) }
        if let arrow = game.bot?.hint?.arrow, game.view == nil, game.state.phase == .playing {
            model.arrows = [BoardArrow(from: arrow.from, to: arrow.to)]
        }
        model.input = input(game, view, premoves: premoves)
        model.transition = game.view != nil ? .review : game.animate ? .normal : .none
        return model
    }

    private func input(_ game: ClientGame, _ view: GameViewState, premoves: Bool) -> BoardInput {
        guard let me = mySide else { return .none }
        switch view.board.input {
        case .move: return .move(me, TargetCache.targets(game.state.fen))
        case .premove: return premoves ? .premove(me, TargetCache.premoves(game.state.fen, me)) : .none
        case .none: return game.state.phase == .study ? .locked(draws: true) : .none
        }
    }

    // MARK: Clocks

    func clock(_ side: Side, _ game: ClientGame) -> RCClockFace {
        let s = game.state
        guard s.tc != nil else { return .untimed }
        guard game.joined else { return .pending }
        let left = s.clocks[side]
        switch s.phase {
        case .study: return .study
        case .waiting, .firstMove, .unknown: return .idle(left)
        case .ended: return .stopped(max(0, left))
        case .playing:
            if game.restartStage(serverNow: controller.serverNow) == .paused, s.frozen != nil { return .stopped(max(0, left)) }
            guard let run = s.clocks.run else { return .idle(left) }
            guard run == side, let end = s.clocks.flagTime else { return .waiting(left) }
            return .running(until: date(end))
        }
    }

    // MARK: Messages

    /// The message of the moment. What a zone already says is not said twice.
    func message(_ view: GameViewState) -> (text: String, kind: GameToastKind)? {
        if let note { return (note, .info) }
        guard let toast = view.toast else { return nil }
        if toast.code == .opponentDisconnected, view.zone == .opponentAway { return nil }
        if toast.code == .hint || (toast.code == .serverError && view.zone == .error) { return nil }
        if toast.code == .premoveSet, view.board.ghost?.kind != .premove { return nil }
        let grace = toast.params.graceEndsAt.map { $0 - controller.serverNow <= 11_000 ? 10 : 30 } ?? 30
        return GameCopy.message(toast, seats, state, graceSeconds: grace).map { ($0, toast.kind) }
    }

    private static let sticky: Set<GameToastCode> = [.premoveSet, .opponentDisconnected, .studyReconnect, .rematchAccepted]

    /// Takes the message away when it had its time. The task ends with the next message.
    func fadeToast() async {
        guard let toast = controller.game.toast, !Self.sticky.contains(toast.code) else { return }
        try? await Task.sleep(for: .seconds(toast.code == .pairCap ? 12 : toast.kind == .bad ? 6 : 4))
        if !Task.isCancelled { controller.act(.clearToast) }
    }

    func fadeNote() async {
        guard note != nil else { return }
        try? await Task.sleep(for: .seconds(4))
        if !Task.isCancelled { clearNote() }
    }

    func dismissMessage() {
        if note != nil {
            clearNote()
        } else if controller.game.toast?.code == .premoveSet {
            controller.premove(nil)
        } else {
            controller.act(.clearToast)
        }
    }

    // MARK: After the end

    func toggleBrowsing() {
        if isBrowsing { show(ply: nil) }
        isBrowsing.toggle()
    }

    /// On a short screen the card comes as a sheet, by itself only the first time.
    func openCardOnce() {
        guard !hasShownCard else { return }
        hasShownCard = true
        sheet = .result
    }

    func showResult() {
        show(ply: nil)
        if hasShownCard { sheet = .result } else { isBrowsing = false }
    }

    /// The end came with a phone in the hand; a review can be opened when the engine has something to show.
    var reviewRoute: AppRoute { .review(ReviewLink(ref: ref, from: .gameOver)) }
}

extension GameViewState.Badge {
    fileprivate var boardBadge: RCEndBadge {
        switch kind {
        case .mate: .mate
        case .win: .win
        case .flag: .flag
        case .draw: .draw
        }
    }
}

/// The squares each piece may go to. They change with the position only, the board asks for them with every picture.
@MainActor
private enum TargetCache {
    private static var moves: (fen: String, targets: BoardTargets) = ("", [:])
    private static var ahead: (fen: String, side: Side, targets: BoardTargets) = ("", .white, [:])

    static func targets(_ fen: String) -> BoardTargets {
        if moves.fen != fen { moves = (fen, (try? Chess(fen: fen))?.boardTargets ?? [:]) }
        return moves.targets
    }

    static func premoves(_ fen: String, _ side: Side) -> BoardTargets {
        if ahead.fen != fen || ahead.side != side { ahead = (fen, side, ChessRules.premoveDestinations(fen, side: side)) }
        return ahead.targets
    }
}
