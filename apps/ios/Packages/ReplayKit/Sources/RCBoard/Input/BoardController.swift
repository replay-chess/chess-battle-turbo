import Foundation
import Observation
import RCChess
import RCDesign

/// Turns touches, keys and VoiceOver into `BoardEvent`s and keeps what is selected (the web's useBoardInput.ts).
@MainActor
@Observable
final class BoardController {
    struct Promotion: Hashable {
        var from: Square
        var to: Square
        var side: Side
        var mode: BoardLogic.Mode
    }

    /// The open picker. The only thing SwiftUI watches; the rest is drawn by the stage.
    private(set) var promotion: Promotion?

    @ObservationIgnored let stage = BoardStage()
    @ObservationIgnored var onEvent: (BoardEvent) -> Void = { _ in }
    @ObservationIgnored var onHaptic: (RCHaptic) -> Void = { _ in }
    /// How long a dropped piece waits on its new square for the position to follow.
    @ObservationIgnored var landingTime = Duration.milliseconds(300)

    @ObservationIgnored private(set) var model = BoardModel(fen: "")
    @ObservationIgnored private var style = BoardStyle()
    @ObservationIgnored private var look = BoardLook.live
    @ObservationIgnored private var surroundings = BoardSurroundings()
    @ObservationIgnored private(set) var selection: BoardLogic.Selection?
    @ObservationIgnored private(set) var confirming: Square?
    @ObservationIgnored private(set) var drawing = BoardDrawing()
    @ObservationIgnored private var preview: BoardArrow?
    @ObservationIgnored private(set) var focus: Square?
    @ObservationIgnored private var press: Press?
    @ObservationIgnored private var landing: Task<Void, Never>?

    /// One finger on the board.
    private struct Press {
        enum Kind {
            /// On a piece that can be picked up. `again`: it was already selected.
            case piece(again: Bool)
            /// Waits for the finger to leave: this square is tapped then.
            case tap(Square)
            /// A long press may start an arrow here.
            case idle(Square)
            case drawing(from: Square)
            case done
        }
        var kind: Kind
        var start: CGPoint
        var isDragging = false
        var hold: Task<Void, Never>?
    }

    private var logic: BoardLogic {
        BoardLogic(placement: stage.placement, input: model.input, premove: model.premoves.first)
    }

    // MARK: From the app

    func update(model next: BoardModel, style: BoardStyle, look: BoardLook) {
        let moved = model.fen != next.fen
        model = next
        self.style = style
        self.look = look
        if moved {
            drawing = BoardDrawing()
            confirming = nil
            landing?.cancel()
        }
        draw()
        if selection != nil, logic.current(selection) == nil {
            // The piece is gone or the input is locked: whatever was in the hand goes back.
            cancelDrag()
            selection = nil
            confirming = nil
            draw()
        } else {
            selection = logic.current(selection)
        }
        if let open = promotion, logic.placement[open.from] != Piece(open.side, .pawn) || logic.mode(at: open.from) == nil {
            // After this update of the view, which must not change what it reads.
            Task { if promotion == open { promotion = nil } }
        }
    }

    func update(surroundings: BoardSurroundings) {
        guard self.surroundings != surroundings else { return }
        self.surroundings = surroundings
        draw()
    }

    private func draw() {
        var shown = drawing
        if let preview { shown.arrows.append(preview) }
        let targets = logic.targets(of: logic.current(selection))
        stage.update(
            model: model, style: style, look: look,
            overlay: BoardOverlay(
                selection: selection?.square, targets: targets, confirming: confirming, drawing: shown, focus: focus),
            surroundings: surroundings)
    }

    // MARK: Touch

    /// True when a finger here may pick up a piece, so a scroll view around the board has to wait.
    func wantsDrag(at point: CGPoint) -> Bool {
        guard style.moving != .click, promotion == nil, let square = stage.square(at: point) else { return false }
        return logic.mode(at: square) != nil
    }

    /// `playsNow`: a target is played when the finger lands. False inside something that scrolls.
    func touchDown(at point: CGPoint, playsNow: Bool) {
        guard press == nil, promotion == nil, model.input != .none else { return }
        focus = nil
        if !drawing.isEmpty {
            drawing = BoardDrawing()
            draw()
        }
        guard let square = stage.square(at: point) else { return }
        let action = logic.tap(square, selected: selection)
        switch action {
        case .deselect where selection?.square == square:
            press = Press(kind: .piece(again: true), start: point)
        case .select:
            apply(action, at: square)
            press = Press(kind: .piece(again: false), start: point)
        case .none, .locked:
            press = Press(kind: action == .locked ? .tap(square) : .idle(square), start: point)
            holdToDraw(from: square)
        case .move, .illegal, .deselect, .cancelPremove:
            press = Press(kind: playsNow ? .done : .tap(square), start: point)
            if playsNow { tap(action, at: square) }
        }
    }

    func touchMoved(to point: CGPoint) {
        guard var now = press else { return }
        let far = hypot(point.x - now.start.x, point.y - now.start.y) > RCBoardTokens.dragSlop
        switch now.kind {
        case .piece(let again):
            if !now.isDragging, far, style.moving != .click, let square = selection?.square {
                now.isDragging = true
                press = now
                if again { onHaptic(.select) }
                stage.beginLift(square, at: point)
            } else if now.isDragging {
                stage.moveLift(to: point)
            }
        case .drawing(let from):
            guard let square = stage.square(at: point), square != preview?.to else { return }
            preview = BoardArrow(from: from, to: square, paint: .line(.pv1))
            draw()
        case .tap, .idle:
            if far {
                now.hold?.cancel()
                now.kind = .done
                press = now
            }
        case .done: break
        }
    }

    func touchUp(at point: CGPoint) {
        guard let now = press else { return }
        press = nil
        now.hold?.cancel()
        switch now.kind {
        case .piece(let again):
            if now.isDragging {
                drop(at: point)
            } else if again {
                deselect()
            }
        case .tap(let square): tap(logic.tap(square, selected: selection), at: square)
        case .drawing(let from):
            preview = nil
            let to = stage.square(at: point) ?? from
            if to == from { drawing.toggle(from, .green) } else { drawing.toggle(BoardArrow(from: from, to: to, paint: .line(.pv1))) }
            draw()
        case .idle, .done: break
        }
    }

    func touchCancelled() {
        guard let now = press else { return }
        press = nil
        now.hold?.cancel()
        if now.isDragging { stage.endLift() }
        if preview != nil {
            preview = nil
            draw()
        }
    }

    /// True while the finger holds a piece or draws: the touch is the board's alone.
    var ownsTouch: Bool {
        guard let press else { return false }
        if case .drawing = press.kind { return true }
        return press.isDragging
    }

    /// The person can no longer finish what the finger began.
    var isTouchOver: Bool {
        if case .done = press?.kind { return true }
        return press == nil
    }

    private func holdToDraw(from square: Square) {
        guard case .locked(draws: true) = model.input else { return }
        press?.hold = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(Int(RCBoardTokens.arrowPressMs)))
            guard !Task.isCancelled, let self, press != nil else { return }
            press?.kind = .drawing(from: square)
            onHaptic(.arrowStart)
        }
    }

    private func cancelDrag() {
        guard press?.isDragging == true else { return }
        press?.isDragging = false
        press?.kind = .done
        stage.endLift()
    }

    private func drop(at point: CGPoint) {
        let square = stage.square(at: point)
        let action = logic.drop(on: square, selected: selection)
        if case .move(_, let to, let mode, let promotes) = action, mode == .move || (promotes && !style.autoQueen) {
            stage.endLift(on: to)
        } else {
            stage.endLift()
        }
        if let square { apply(action, at: square) }
    }

    // MARK: Decisions

    /// A finger's tap: the settings "drag only" and "tap twice" apply.
    private func tap(_ action: BoardLogic.Action, at square: Square) {
        guard case .move = action else { return apply(action, at: square) }
        if style.moving == .drag {
            deselect()
        } else if style.confirmsTaps, confirming != square {
            confirming = square
            draw()
            onHaptic(.select)
        } else {
            apply(action, at: square)
        }
    }

    private func apply(_ action: BoardLogic.Action, at square: Square) {
        switch action {
        case .none: break
        case .select(let next):
            confirming = nil
            selection = next
            draw()
            onHaptic(.select)
            onEvent(.selected(next.square))
        case .deselect: deselect()
        case .move(let from, let to, let mode, let promotes):
            deselect()
            if promotes, !style.autoQueen, let side = logic.placement[from]?.side {
                promotion = Promotion(from: from, to: to, side: side, mode: mode)
                onEvent(.promotionOpened(BoardMove(from: from, to: to)))
            } else {
                play(BoardMove(from: from, to: to, promotion: promotes ? .queen : nil), mode)
            }
        case .illegal(let from, let to):
            stage.shake(from)
            onHaptic(.illegalMove)
            onEvent(.illegal(from: from, to: to))
        case .cancelPremove: cancelPremove()
        case .locked: onEvent(.locked(square))
        }
    }

    private func cancelPremove() {
        deselect()
        onHaptic(.premove)
        onEvent(.premoveCancelled)
    }

    private func deselect() {
        guard selection != nil || confirming != nil else { return }
        selection = nil
        confirming = nil
        draw()
        onEvent(.selected(nil))
    }

    private func play(_ move: BoardMove, _ mode: BoardLogic.Mode) {
        guard mode == .move else {
            stage.returnLanded()
            onHaptic(.premove)
            onEvent(.premove(move))
            return
        }
        onEvent(.move(move))
        landing?.cancel()
        landing = Task { [weak self, landingTime] in
            try? await Task.sleep(for: landingTime)
            if !Task.isCancelled { self?.stage.returnLanded() }
        }
    }

    // MARK: Promotion

    func promote(to kind: PieceKind) {
        guard let open = promotion else { return }
        promotion = nil
        onHaptic(.select)
        play(BoardMove(from: open.from, to: open.to, promotion: kind), open.mode)
    }

    func cancelPromotion() {
        guard let open = promotion else { return }
        promotion = nil
        stage.returnLanded()
        onEvent(.promotionCancelled(open.from))
    }

    // MARK: Keyboard and VoiceOver

    enum Key { case step(BoardDirection), activate, cancel, promote(PieceKind) }

    /// Escape has something to take back; otherwise the key belongs to the screen.
    var canCancel: Bool { promotion != nil || selection != nil || !model.premoves.isEmpty || !drawing.isEmpty }

    /// False when the board has no use for the key.
    func key(_ key: Key) -> Bool {
        switch key {
        case .promote(let kind):
            guard promotion != nil else { return false }
            promote(to: kind)
        case .cancel:
            if promotion != nil {
                cancelPromotion()
            } else if selection != nil {
                deselect()
            } else if !model.premoves.isEmpty {
                cancelPremove()
            } else if !drawing.isEmpty {
                drawing = BoardDrawing()
                draw()
            } else {
                return false
            }
        case .step(let direction):
            guard promotion == nil else { return false }
            // The first key only shows where the focus is.
            focus = focus?.stepped(direction, orientation: model.orientation) ?? firstFocus
            draw()
        case .activate:
            guard promotion == nil, let focus else { return false }
            activate(focus)
        }
        return true
    }

    func hideFocus() {
        guard focus != nil else { return }
        focus = nil
        draw()
    }

    private var firstFocus: Square {
        selection?.square ?? model.lastMove?.to ?? logic.placement.king(of: model.orientation) ?? Square.all[60]
    }

    /// A press by VoiceOver, Switch Control or the keyboard. It is never "first tap of two".
    func activate(_ square: Square) {
        guard promotion == nil else { return }
        drawing = BoardDrawing()
        apply(logic.tap(square, selected: selection), at: square)
        draw()
    }

    /// "e4, white knight".
    func label(of square: Square) -> String {
        "\(square.name), \(logic.placement[square]?.spokenName ?? "empty")"
    }

    /// "selected", "legal move", the badge: what a person cannot see in the label.
    func value(of square: Square) -> String {
        var parts: [String] = []
        if selection?.square == square { parts.append("selected") }
        if logic.targets(of: logic.current(selection)).contains(square) { parts.append("legal move") }
        if model.check == square { parts.append("in check") }
        if model.premoves.contains(where: { $0.from == square || $0.to == square }) { parts.append("premove") }
        if let move = model.lastMove, move.from == square || move.to == square, style.showsLastMove { parts.append("last move") }
        if let badge = model.badges[square] { parts.append(badge.label) }
        return parts.joined(separator: ", ")
    }

    func isPlayable(_ square: Square) -> Bool { logic.mode(at: square) != nil }
    func isTarget(_ square: Square) -> Bool { logic.targets(of: logic.current(selection)).contains(square) }
}
