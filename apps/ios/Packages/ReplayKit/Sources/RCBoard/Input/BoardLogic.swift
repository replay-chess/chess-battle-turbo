import RCChess
import RCDesign

/// What a press, a tap or a drop means (a port of the web board's logic.ts). Pure: no views, no time.
struct BoardLogic {
    enum Mode: Hashable { case move, premove }

    struct Selection: Hashable {
        var square: Square
        var mode: Mode
    }

    enum Action: Hashable {
        case none
        case select(Selection)
        case deselect
        case move(from: Square, to: Square, mode: Mode, promotes: Bool)
        case illegal(from: Square, to: Square)
        case cancelPremove
        case locked
    }

    var placement: BoardPlacement
    var input: BoardInput
    var premove: BoardMove?

    /// How a piece on the square can be picked up now, if at all.
    func mode(at square: Square) -> Mode? {
        guard let piece = placement[square] else { return nil }
        switch input {
        case .move(let side, _): return piece.side == side ? .move : nil
        case .premove(let side, _): return piece.side == side ? .premove : nil
        case .none, .locked: return nil
        }
    }

    /// The selection as it stands now: the turn may have passed since it was made.
    func current(_ selection: Selection?) -> Selection? {
        guard let selection, let mode = mode(at: selection.square) else { return nil }
        return Selection(square: selection.square, mode: mode)
    }

    func targets(of selection: Selection?) -> [Square] {
        guard let selection else { return [] }
        switch input {
        case .move(_, let targets), .premove(_, let targets): return targets[selection.square] ?? []
        case .none, .locked: return []
        }
    }

    /// A tap or Enter on a square.
    func tap(_ square: Square, selected: Selection?) -> Action {
        let selection = current(selected)
        if let premove, square == premove.from, selection == nil || selection?.square == square { return .cancelPremove }
        if let selection {
            if square == selection.square { return .deselect }
            if targets(of: selection).contains(square) { return play(selection, to: square) }
            if let mode = mode(at: square) { return .select(Selection(square: square, mode: mode)) }
            return placement[square] == nil ? .deselect : .illegal(from: selection.square, to: square)
        }
        if let mode = mode(at: square) { return .select(Selection(square: square, mode: mode)) }
        if case .locked = input, placement[square] != nil { return .locked }
        return .none
    }

    /// The end of a drag that began on the selected square. `square` nil: outside the board.
    func drop(on square: Square?, selected: Selection?) -> Action {
        guard let selection = current(selected), let square, square != selection.square else { return .none }
        return targets(of: selection).contains(square)
            ? play(selection, to: square) : .illegal(from: selection.square, to: square)
    }

    private func play(_ selection: Selection, to square: Square) -> Action {
        .move(
            from: selection.square, to: square, mode: selection.mode,
            promotes: placement.isPromotion(from: selection.square, to: square))
    }
}

/// Arrows and marks that a person draws while moves are locked.
struct BoardDrawing: Hashable {
    var arrows: [BoardArrow] = []
    var marks: [Square: RCHighlight] = [:]
    var isEmpty: Bool { arrows.isEmpty && marks.isEmpty }

    /// Drawing the same arrow again removes it; another colour replaces it.
    mutating func toggle(_ arrow: BoardArrow) {
        if let i = arrows.firstIndex(where: { $0.from == arrow.from && $0.to == arrow.to }) {
            if arrows[i].paint == arrow.paint { arrows.remove(at: i) } else { arrows[i] = arrow }
        } else {
            arrows.append(arrow)
        }
    }

    mutating func toggle(_ square: Square, _ color: RCHighlight) {
        marks[square] = marks[square] == color ? nil : color
    }
}
