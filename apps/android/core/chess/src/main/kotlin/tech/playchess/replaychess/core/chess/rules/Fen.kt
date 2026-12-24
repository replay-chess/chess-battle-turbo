package tech.playchess.replaychess.core.chess.rules

const val INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

/** Questions a FEN answers without a board. None of them checks that the position is legal; [errorIn] does the most of it. */
object Fen {
    private val SPACES = Regex("\\s+")
    private val EN_PASSANT = Regex("-|[a-h][36]")
    private const val PIECES = "prnbqkPRNBQK"

    /** Why chess.js refuses [fen], in its words; null when the FEN is valid. All six fields are needed. */
    fun errorIn(fen: String): String? {
        val fields = fields(fen)
        if (fields.size != 6) return "Invalid FEN: must contain six space-delimited fields"
        val fullmoves = leadingInt(fields[5])
        if (fullmoves == null || fullmoves <= 0) return "Invalid FEN: move number must be a positive integer"
        val halfmoves = leadingInt(fields[4])
        if (halfmoves == null || halfmoves < 0) return "Invalid FEN: half move counter number must be a non-negative integer"
        if (!EN_PASSANT.matches(fields[3])) return "Invalid FEN: en-passant square is invalid"
        if (fields[2].any { it !in "kKqQ-" }) return "Invalid FEN: castling availability is invalid"
        if (fields[1] != "w" && fields[1] != "b") return "Invalid FEN: side-to-move is invalid"
        val rows = fields[0].split('/')
        if (rows.size != 8) return "Invalid FEN: piece data does not contain 8 '/'-delimited rows"
        rows.firstNotNullOfOrNull(::errorInRow)?.let { return it }
        val enPassantRank = fields[3].getOrNull(1)
        if ((enPassantRank == '3' && fields[1] == "w") || (enPassantRank == '6' && fields[1] == "b")) {
            return "Invalid FEN: illegal en-passant square"
        }
        for ((letter, name) in listOf('K' to "white", 'k' to "black")) {
            val kings = fields[0].count { it == letter }
            if (kings == 0) return "Invalid FEN: missing $name king"
            if (kings > 1) return "Invalid FEN: too many $name kings"
        }
        if ((rows.first() + rows.last()).any { it == 'p' || it == 'P' }) return "Invalid FEN: some pawns are on the edge rows"
        return null
    }

    private fun errorInRow(row: String): String? {
        var squares = 0
        var previousWasNumber = false
        for (letter in row) {
            if (letter in '0'..'9') {
                if (previousWasNumber) return "Invalid FEN: piece data is invalid (consecutive number)"
                squares += letter - '0'
                previousWasNumber = true
            } else {
                if (letter !in PIECES) return "Invalid FEN: piece data is invalid (invalid piece)"
                squares++
                previousWasNumber = false
            }
        }
        return if (squares == 8) null else "Invalid FEN: piece data is invalid (too many squares in rank)"
    }

    fun isValid(fen: String): Boolean = errorIn(fen) == null

    internal fun fields(fen: String): List<String> = fen.split(SPACES)

    /** JavaScript's `parseInt`: the digits at the start, so "12abc" is 12. */
    internal fun leadingInt(text: String): Int? {
        val sign = if (text.startsWith('-')) -1 else 1
        val digits = text.dropWhile { it == '-' || it == '+' }.takeWhile { it in '0'..'9' }
        if (digits.isEmpty() || text.length - text.trimStart('-', '+').length > 1) return null
        return sign * (digits.toBigInteger().min(MAX_COUNTER)).toInt()
    }

    private val MAX_COUNTER = 1_000_000_000.toBigInteger()

    fun sideToMove(fen: String): Side = if (fen.split(' ').getOrNull(1) == "b") Side.BLACK else Side.WHITE

    /** The number of the next move; 1 when the field is missing. */
    fun fullmoveOf(fen: String): Int = fen.split(' ').getOrNull(5)?.let(::leadingInt)?.takeIf { it > 0 } ?: 1

    /** The absolute ply of the position: 0 before White's first move, 1 before Black's. */
    fun startPlyOf(fen: String): Int = 2 * (fullmoveOf(fen) - 1) + if (sideToMove(fen) == Side.BLACK) 1 else 0

    fun isInitial(fen: String): Boolean = fen.trim() == INITIAL_FEN

    /** Placement, side to move, castling and en passant: two positions with the same EPD are the same to look at. */
    fun epdOf(fen: String): String = fen.trim().split(SPACES).take(4).joinToString(" ")

    /** The pieces by square, from the first field. It never fails: what it does not understand is left out. */
    fun placement(fen: String): Map<Square, Piece> {
        val pieces = LinkedHashMap<Square, Piece>()
        fen.substringBefore(' ').split('/').take(8).forEachIndexed { row, text ->
            var file = 0
            for (letter in text) {
                if (letter in '0'..'9') {
                    file += letter - '0'
                    continue
                }
                val piece = Piece.ofFenLetter(letter)
                if (piece != null && file < 8) pieces[Square(row * 8 + file)] = piece
                file++
            }
        }
        return pieces
    }
}
