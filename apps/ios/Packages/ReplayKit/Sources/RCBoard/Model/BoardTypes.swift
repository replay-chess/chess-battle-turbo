import RCChess
import RCDesign

/// A move as the board sees it: two squares and, for a pawn that reaches the last rank, what it becomes.
public typealias BoardMove = UCIMove

extension UCIMove {
    /// "e2e4", "e7e8q", also as a person writes it: "E7-E8Q". Nil for anything else.
    public init?(uci: String) { self.init(uci.lowercased().filter { $0 != "-" }) }

    /// In the order of the picker.
    public static let promotions: [PieceKind] = [.queen, .rook, .bishop, .knight]
}

/// Where each piece may go, for the side that has the input.
public typealias BoardTargets = [Square: [Square]]

extension Chess {
    /// Every legal move of the side to move, for `BoardInput.move`. For a premove: `ChessRules.premoveDestinations`.
    public var boardTargets: BoardTargets {
        var targets = BoardTargets()
        for move in legalUCIMoves where targets[move.from]?.contains(move.to) != true { targets[move.from, default: []].append(move.to) }
        return targets
    }
}

/// Who may touch the board now.
public enum BoardInput: Hashable, Sendable {
    /// Watching. Touches do nothing.
    case none
    /// Moves are locked for now (the study phase, a pending move): tapping a piece reports `BoardEvent.locked`. With
    /// `draws`, a long press draws arrows and marks.
    case locked(draws: Bool = false)
    /// `Side` is to move and may go to these squares.
    case move(Side, BoardTargets)
    /// It is the opponent's turn; `Side` may set a premove to these squares.
    case premove(Side, BoardTargets)
}

public struct BoardArrow: Hashable, Sendable {
    public enum Paint: Hashable, Sendable {
        /// The amber of a hint.
        case standard
        /// An engine line or a colour that a lesson names.
        case line(RCArrowColor)
        /// The colour of a move grade, or any other.
        case color(RCColorValue)
    }

    public var from: Square
    public var to: Square
    public var paint: Paint

    public init(from: Square, to: Square, paint: Paint = .standard) {
        self.from = from
        self.to = to
        self.paint = paint
    }

    public init(_ move: BoardMove, paint: Paint = .standard) { self.init(from: move.from, to: move.to, paint: paint) }
}

/// The badge at the corner of a square. One grade on the board at a time and never during a live game (`05` §8.7).
public enum BoardBadge: Hashable, Sendable {
    case grade(RCMoveGrade)
    /// On a king when the game is over. The picture follows the king's colour.
    case end(RCEndBadge)

    public var label: String {
        switch self {
        case .grade(let grade): grade.label
        case .end(let end): end.label
        }
    }
}

/// A move that is not on the board yet: a premove, or a move that waits for the connection. Its piece stands half
/// transparent on the target.
public struct BoardGhost: Hashable, Sendable {
    public var piece: Piece
    public var square: Square

    public init(_ piece: Piece, on square: Square) {
        self.piece = piece
        self.square = square
    }
}

/// How pieces travel to the next position.
public enum BoardTransition: Hashable, Sendable {
    /// The speed of the person's settings: live games.
    case normal
    /// Stepping through a review: 120 ms.
    case review
    /// Jump: a new game, a snapshot from the server, a far jump in a move list.
    case none
}

/// Everything a board shows. Value in, `BoardEvent` out: the board never changes the position by itself.
public struct BoardModel: Hashable, Sendable {
    /// Only the first field, the placement, is read.
    public var fen: String
    /// The side at the bottom.
    public var orientation: Side
    /// Coloured, and the hint for which piece slides.
    public var lastMove: BoardMove?
    /// The square of a king in check.
    public var check: Square?
    /// Squares of the premoves that are set, in order. Tapping the first one's piece cancels.
    public var premoves: [BoardMove]
    public var ghosts: [BoardGhost]
    /// Explanations: a wash over the square.
    public var highlights: [Square: RCHighlight]
    /// Trainer hints and review: an inset ring.
    public var rings: [Square: RCColorValue]
    public var arrows: [BoardArrow]
    public var badges: [Square: BoardBadge]
    /// 90 % opacity: waiting for the opponent, a finished zone.
    public var isDimmed: Bool
    public var input: BoardInput
    public var transition: BoardTransition

    public init(
        fen: String, orientation: Side = .white, lastMove: BoardMove? = nil, check: Square? = nil,
        premoves: [BoardMove] = [], ghosts: [BoardGhost] = [], highlights: [Square: RCHighlight] = [:],
        rings: [Square: RCColorValue] = [:], arrows: [BoardArrow] = [], badges: [Square: BoardBadge] = [:],
        isDimmed: Bool = false, input: BoardInput = .none, transition: BoardTransition = .normal
    ) {
        self.fen = fen
        self.orientation = orientation
        self.lastMove = lastMove
        self.check = check
        self.premoves = premoves
        self.ghosts = ghosts
        self.highlights = highlights
        self.rings = rings
        self.arrows = arrows
        self.badges = badges
        self.isDimmed = isDimmed
        self.input = input
        self.transition = transition
    }
}

/// What the person did. The board already played the haptics `select`, `illegalMove`, `premove` and `arrowStart`.
public enum BoardEvent: Hashable, Sendable {
    /// A legal move, promotion chosen. Show the new position in the same turn of the run loop; the piece already stands
    /// there. When the position does not change, the piece goes back.
    case move(BoardMove)
    case premove(BoardMove)
    case premoveCancelled
    /// A target that is not legal. The piece shook.
    case illegal(from: Square, to: Square)
    /// A tap on a piece while the input is `locked`.
    case locked(Square)
    /// The selected square, nil when nothing is selected any more.
    case selected(Square?)
    case promotionOpened(BoardMove)
    /// The pawn is back on its square.
    case promotionCancelled(Square)
}

/// The person's board and piece settings (`05` §11). Put them in the environment with `.boardStyle(_:)`.
public struct BoardStyle: Hashable, Sendable {
    public enum Coordinates: String, CaseIterable, Sendable { case inside, outside, off }
    public enum Moving: String, CaseIterable, Sendable { case both, click, drag }
    public enum Slide: String, CaseIterable, Sendable { case normal, fast, off }

    public var theme: RCBoardThemeID
    public var coordinates: Coordinates
    public var showsLastMove: Bool
    public var showsLegalMoves: Bool
    public var moving: Moving
    public var autoQueen: Bool
    /// The first tap on a target marks it, the second plays.
    public var confirmsTaps: Bool
    public var largePieces: Bool
    public var pieceShadows: Bool
    public var slide: Slide
    /// Darker squares in the dark theme.
    public var dimsInDark: Bool

    public init(
        theme: RCBoardThemeID = RCBoardTokens.defaultTheme, coordinates: Coordinates = .inside, showsLastMove: Bool = true,
        showsLegalMoves: Bool = true, moving: Moving = .both, autoQueen: Bool = false, confirmsTaps: Bool = false,
        largePieces: Bool = false, pieceShadows: Bool = true, slide: Slide = .normal, dimsInDark: Bool = true
    ) {
        self.theme = theme
        self.coordinates = coordinates
        self.showsLastMove = showsLastMove
        self.showsLegalMoves = showsLegalMoves
        self.moving = moving
        self.autoQueen = autoQueen
        self.confirmsTaps = confirmsTaps
        self.largePieces = largePieces
        self.pieceShadows = pieceShadows
        self.slide = slide
        self.dimsInDark = dimsInDark
    }
}

/// Which family of colours a board has.
public enum BoardLook: Hashable, Sendable {
    /// The theme of the person's settings, with bevelled squares: games, review, training.
    case live
    /// Flat paper colours with coordinates: lessons and articles.
    case lesson
    /// Flat, without coordinates, larger pieces: 44 to 120 pt in lists.
    case mini
}
