package tech.playchess.replaychess.core.chess.rules

/**
 * A position with its history: chess.js 1.4.0 in Kotlin. Same legal moves in the same order, same SAN, same FEN, same ends
 * of the game. It changes when a move is played and is not safe to share between threads; [GameLine] is the immutable form.
 *
 * Build a game by playing its moves from the start FEN. Loading a later FEN loses the threefold history.
 *
 * @throws FenException when [fen] is not valid. Missing last fields are filled in ("- - 0 1").
 */
class Chess(fen: String = INITIAL_FEN) {
    private var position = Position()
    private val undos = ArrayList<Played>()
    private val seen = HashMap<String, Int>()

    private class Played(val undo: Position.Undo, val move: Move, val key: String)

    init {
        load(fen)
    }

    private fun load(text: String) {
        var fields = Fen.fields(text)
        if (fields.size in 2..5) fields = fields + DEFAULT_FIELDS.takeLast(6 - fields.size)
        Fen.errorIn(fields.joinToString(" "))?.let { throw FenException(it) }
        var square = 0
        for (letter in fields[0]) {
            val piece = Piece.ofFenLetter(letter)
            when {
                letter == '/' -> square += 8
                piece == null -> square += letter - '0'
                else -> {
                    val side = piece.side.ordinal
                    position.board[square] = Position.code(side, codeOf(piece.kind)).toByte()
                    if (piece.kind == PieceKind.KING) position.kings[side] = square
                    square++
                }
            }
        }
        position.turn = if (fields[1] == "w") Position.WHITE else Position.BLACK
        for (letter in fields[2]) {
            when (letter) {
                'K' -> position.castling[0] = position.castling[0] or Position.KING_WING
                'Q' -> position.castling[0] = position.castling[0] or Position.QUEEN_WING
                'k' -> position.castling[1] = position.castling[1] or Position.KING_WING
                'q' -> position.castling[1] = position.castling[1] or Position.QUEEN_WING
            }
        }
        position.enPassant = Square.parse(fields[3])?.let(::cellOf) ?: Position.NONE
        position.halfmoves = checkNotNull(Fen.leadingInt(fields[4]))
        position.fullmoves = checkNotNull(Fen.leadingInt(fields[5]))
        seen[position.key()] = 1
    }

    fun copy(): Chess {
        val other = Chess()
        other.position = position.copy()
        other.undos += undos
        other.seen.clear()
        other.seen += seen
        return other
    }

    // The position

    val turn: Side get() = sideOf(position.turn)

    /** The number of the next move. */
    val fullmoves: Int get() = position.fullmoves

    /** Moves by either side since the last capture or pawn move. */
    val halfmoves: Int get() = position.halfmoves

    /** How many moves were played on this board. */
    val ply: Int get() = undos.size

    /** The moves played on this board, first one first. */
    val history: List<Move> get() = undos.map { it.move }

    operator fun get(square: Square): Piece? = pieceOf(position.board[cellOf(square)].toInt())

    /** Every piece in reading order: a8, b8 … h1. */
    val pieces: Map<Square, Piece>
        get() = Square.all.mapNotNull { square -> this[square]?.let { square to it } }.toMap()

    fun king(side: Side): Square? = position.kings[side.ordinal].takeIf { it != Position.NONE }?.let(::squareOf)

    /** The squares of [by]'s pieces that attack [square], in reading order. Pinned pieces count. */
    fun attackers(square: Square, by: Side): List<Square> =
        position.attackers(by.ordinal, cellOf(square)).map(::squareOf)

    fun isAttacked(square: Square, by: Side): Boolean = position.isAttacked(by.ordinal, cellOf(square))

    /** Whether [by] would attack [square] if the piece on [gone] were not there. */
    internal fun isAttackedWithout(gone: Square, square: Square, by: Side): Boolean {
        val probe = position.copy()
        probe.board[cellOf(gone)] = 0
        return probe.isAttacked(by.ordinal, cellOf(square))
    }

    fun castlingRights(side: Side): CastlingRights {
        val rights = position.castling[side.ordinal]
        return CastlingRights(rights and Position.KING_WING != 0, rights and Position.QUEEN_WING != 0)
    }

    /** The square behind a pawn that just moved two squares, when an enemy pawn stands beside it. The capture may be illegal. */
    val enPassantTarget: Square? get() = position.enPassant.takeIf { it != Position.NONE }?.let(::squareOf)

    /** The FEN. It names the en passant square only when the capture is legal. */
    val fen: String get() = fen(legalEnPassant())

    private fun fen(enPassant: Square?): String = buildString(90) {
        var empty = 0
        for (index in 0 until 64) {
            val piece = this@Chess[Square(index)]
            if (piece == null) {
                empty++
            } else {
                if (empty > 0) append(empty)
                empty = 0
                append(piece.fenLetter)
            }
            if (index and 7 == 7) {
                if (empty > 0) append(empty)
                empty = 0
                if (index != 63) append('/')
            }
        }
        append(' ').append(turn.letter).append(' ')
        val white = castlingRights(Side.WHITE)
        val black = castlingRights(Side.BLACK)
        val before = length
        if (white.kingside) append('K')
        if (white.queenside) append('Q')
        if (black.kingside) append('k')
        if (black.queenside) append('q')
        if (length == before) append('-')
        append(' ').append(enPassant?.name ?: "-").append(' ').append(halfmoves).append(' ').append(fullmoves)
    }

    private fun legalEnPassant(): Square? {
        val target = position.enPassant
        if (target == Position.NONE) return null
        val us = position.turn
        val pawn = target + if (us == Position.WHITE) 16 else -16
        for (from in intArrayOf(pawn + 1, pawn - 1)) {
            if (from and Position.OFF != 0) continue
            if (position.board[from].toInt() != Position.code(us, Position.PAWN)) continue
            val undo = position.make(RawMove(from, target, Position.PAWN, Position.PAWN, 0, Position.EP_CAPTURE))
            val legal = !position.isKingAttacked(us)
            position.unmake(undo)
            if (legal) return squareOf(target)
        }
        return null
    }

    // How the game stands

    /** The side to move is in check. */
    val isCheck: Boolean get() = position.isKingAttacked(position.turn)
    val hasLegalMove: Boolean get() = position.hasLegalMove()
    val isCheckmate: Boolean get() = isCheck && !hasLegalMove
    val isStalemate: Boolean get() = !isCheck && !hasLegalMove

    /** The position is on the board for the third time, counted from the FEN this board was made from. */
    val isThreefoldRepetition: Boolean get() = (seen[position.key()] ?: 0) >= 3
    val isFiftyMoves: Boolean get() = position.halfmoves >= 100

    /** Two kings, one minor piece more, or any number of bishops that all stand on one colour. */
    val isInsufficientMaterial: Boolean
        get() {
            val others = pieces.filterValues { it.kind != PieceKind.KING }
            if (others.isEmpty()) return true
            val kinds = others.values.map { it.kind }
            if (kinds.size == 1 && (kinds[0] == PieceKind.BISHOP || kinds[0] == PieceKind.KNIGHT)) return true
            return kinds.all { it == PieceKind.BISHOP } && others.keys.map { it.isLight }.distinct().size == 1
        }

    // Moves

    /** All legal moves in the order of chess.js; with [from] only the moves of that piece. */
    fun legalMoves(from: Square? = null): List<Move> {
        val all = position.legalMoves()
        val wanted = if (from == null) all else all.filter { it.from == cellOf(from) }
        return wanted.map { describe(it, all) }
    }

    /** The same moves without the work of naming them. */
    fun legalUciMoves(): List<UciMove> = position.legalMoves().map(::uciOf)

    /** Where the piece on [from] may go, each square once. */
    fun destinations(from: Square): List<Square> =
        position.legalMoves(only = cellOf(from)).map { squareOf(it.to) }.distinct()

    /** The destinations of every piece that can move. */
    fun destinations(): Map<Square, List<Square>> =
        position.legalMoves().groupBy({ squareOf(it.from) }, { squareOf(it.to) }).mapValues { it.value.distinct() }

    /**
     * Plays [move]; null, and nothing changes, when it is not legal. A promotion must name its piece. A promotion piece on
     * any other move is ignored, as chess.js does.
     */
    fun play(move: UciMove): Move? {
        val all = position.legalMoves()
        val from = cellOf(move.from)
        val to = cellOf(move.to)
        val promotion = move.promotion?.let(::codeOf) ?: 0
        val found = all.firstOrNull { it.from == from && it.to == to && (it.promotion == 0 || it.promotion == promotion) }
        return found?.let { commit(it, all) }
    }

    /** Null for text that is not a move, too. */
    fun play(uci: String): Move? = UciMove.parse(uci)?.let(::play)

    /** Plays a move in algebraic notation. It takes the loose forms chess.js takes: `Nge7` for `Ne7`, `e2-e4`, `0-0`. */
    fun playSan(san: String): Move? = parseSan(san)?.let { commit(it, position.legalMoves()) }

    private fun commit(raw: RawMove, all: List<RawMove>): Move {
        val move = describe(raw, all)
        val undo = position.make(raw)
        val key = position.key()
        seen.merge(key, 1, Int::plus)
        undos += Played(undo, move, key)
        return move
    }

    /** Takes back the last move played on this board. */
    fun undo(): Move? {
        val last = undos.removeLastOrNull() ?: return null
        position.unmake(last.undo)
        val count = seen.getValue(last.key) - 1
        if (count == 0) seen.remove(last.key) else seen[last.key] = count
        return last.move
    }

    /** Whether the side to move can mate at once. */
    val hasMateInOne: Boolean
        get() = position.legalMoves().any { move ->
            val undo = position.make(move)
            val mate = isCheckmate
            position.unmake(undo)
            mate
        }

    /** The number of ways to play [depth] moves: the test of the move generator. */
    fun perft(depth: Int): Long {
        require(depth > 0)
        return position.perft(depth)
    }

    // Notation

    private fun describe(raw: RawMove, all: List<RawMove>): Move = Move(
        side = turn,
        piece = kindOf(raw.piece),
        from = squareOf(raw.from),
        to = squareOf(raw.to),
        captured = raw.captured.takeIf { it != 0 }?.let(::kindOf),
        promotion = raw.promotion.takeIf { it != 0 }?.let(::kindOf),
        castling = when {
            raw.has(Position.KING_WING) -> Wing.KINGSIDE
            raw.has(Position.QUEEN_WING) -> Wing.QUEENSIDE
            else -> null
        },
        isEnPassant = raw.has(Position.EP_CAPTURE),
        san = sanOf(raw, all),
    )

    /** [all] are the legal moves, or at least those of the same kind of piece. */
    private fun sanOf(move: RawMove, all: List<RawMove>): String = buildString(8) {
        if (move.has(Position.KING_WING)) {
            append("O-O")
        } else if (move.has(Position.QUEEN_WING)) {
            append("O-O-O")
        } else {
            val isCapture = move.has(Position.CAPTURE or Position.EP_CAPTURE)
            if (move.piece != Position.PAWN) {
                append(kindOf(move.piece).letter.uppercaseChar()).append(disambiguator(move, all))
            } else if (isCapture) {
                append(squareOf(move.from).fileLetter)
            }
            if (isCapture) append('x')
            append(squareOf(move.to).name)
            if (move.promotion != 0) append('=').append(kindOf(move.promotion).letter.uppercaseChar())
        }
        val undo = position.make(move)
        if (isCheck) append(if (hasLegalMove) '+' else '#')
        position.unmake(undo)
    }

    private fun disambiguator(move: RawMove, all: List<RawMove>): String {
        val rivals = all.filter { it.piece == move.piece && it.to == move.to && it.from != move.from }
        if (rivals.isEmpty()) return ""
        val from = squareOf(move.from)
        val sameFile = rivals.any { squareOf(it.from).file == from.file }
        val sameRank = rivals.any { squareOf(it.from).rank == from.rank }
        return when {
            sameFile && sameRank -> from.name
            sameFile -> from.name.drop(1)
            else -> from.name.take(1)
        }
    }

    private fun parseSan(san: String): RawMove? {
        val clean = when (val stripped = strip(san)) {
            "0-0" -> "O-O"
            "0-0-0" -> "O-O-O"
            else -> stripped
        }
        if (clean.isEmpty()) return null
        val inferred = inferKind(clean)
        val strict = movesOf(inferred)
        strict.firstOrNull { strip(sanOf(it, strict)) == clean }?.let { return it }
        val match = SQUARE_TO_SQUARE.find(clean) ?: LOOSE.find(clean) ?: return null
        val (pieceText, from, to, promotionText) = match.destructured
        val piece = pieceText.firstOrNull()?.let { codeOf(checkNotNull(PieceKind.ofLetter(it.lowercaseChar()))) }
        val promotion = promotionText.firstOrNull()?.let { codeOf(checkNotNull(PieceKind.ofLetter(it.lowercaseChar()))) }
        val moves = if (piece != null) position.legalMoves(kind = piece) else strict
        if (from.isEmpty()) return moves.firstOrNull { strip(sanOf(it, moves)).replaceFirst("x", "") == clean }
        return moves.firstOrNull {
            val origin = squareOf(it.from).name
            (piece == null || piece == it.piece) &&
                squareOf(it.to).name == to &&
                (origin == from || (from.length == 1 && from in origin)) &&
                (promotion == null || promotion == it.promotion)
        }
    }

    /** [NO_KIND] gives no moves, [Position.ANY] gives all. */
    private fun movesOf(kind: Int): List<RawMove> =
        if (kind == NO_KIND) emptyList() else position.legalMoves(kind = kind)

    private fun inferKind(san: String): Int {
        val first = san[0]
        if (first in 'a'..'h') return if (TWO_SQUARES.containsMatchIn(san)) Position.ANY else Position.PAWN
        if (first == 'o' || first == 'O') return Position.KING
        return PieceKind.ofLetter(first.lowercaseChar())?.let(::codeOf) ?: NO_KIND
    }

    private companion object {
        val DEFAULT_FIELDS = listOf("-", "-", "0", "1")
        const val NO_KIND = 0

        val DECORATION = Regex("[+#]?[?!]*\\z")
        val TWO_SQUARES = Regex("[a-h]\\d.*[a-h]\\d")
        val SQUARE_TO_SQUARE = Regex("([pnbrqkPNBRQK])?([a-h][1-8])x?-?([a-h][1-8])([qrbnQRBN])?")
        val LOOSE = Regex("([pnbrqkPNBRQK])?([a-h]?[1-8]?)x?-?([a-h][1-8])([qrbnQRBN])?")

        fun strip(san: String): String = san.replaceFirst("=", "").replaceFirst(DECORATION, "")

        fun cellOf(square: Square): Int = square.index + (square.index and 0x38)

        fun squareOf(cell: Int): Square = Square((cell + (cell and 7)) shr 1)

        fun sideOf(code: Int): Side = if (code == Position.WHITE) Side.WHITE else Side.BLACK

        fun codeOf(kind: PieceKind): Int = kind.ordinal + 1

        fun kindOf(code: Int): PieceKind = PieceKind.entries[code - 1]

        fun pieceOf(code: Int): Piece? = if (code == 0) null else Piece(sideOf(code shr 3), kindOf(code and 7))

        fun uciOf(move: RawMove): UciMove =
            UciMove(squareOf(move.from), squareOf(move.to), move.promotion.takeIf { it != 0 }?.let(::kindOf))
    }
}
