package tech.playchess.replaychess.core.chess.review

import tech.playchess.replaychess.core.chess.rules.PieceKind
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove

/** The server's formats for moves: a number for each, or words in UCI with "-" for an unknown one. */
object MoveCode {
    private const val MAX = 63 + 64 * 63 + 4096 * 4
    private val PROMOTIONS = listOf(null, PieceKind.KNIGHT, PieceKind.BISHOP, PieceKind.ROOK, PieceKind.QUEEN)

    /** a1 is 0, h1 is 7, h8 is 63. */
    private fun numberOf(square: Square) = square.file + 8 * square.rank

    /** The start square plus 64 times the target plus 4096 times the promotion. 0 is no move. */
    fun encode(uci: String): Int {
        val move = requireNotNull(UciMove.parse(uci)?.takeIf { it.from != it.to }) { "$uci is not a move" }
        return numberOf(move.from) + 64 * numberOf(move.to) + 4096 * PROMOTIONS.indexOf(move.promotion)
    }

    /** Null for 0, the unknown move. */
    fun decode(code: Int): String? {
        if (code == 0) return null
        require(code in 0..MAX && code % 64 != code / 64 % 64) { "$code is not a move" }
        fun square(number: Int) = checkNotNull(Square.at(number % 8, number / 8))
        return UciMove(square(code % 64), square(code / 64 % 64), PROMOTIONS[code / 4096]).uci
    }

    /** The `best` of a review. Null where the move is unknown or cannot be read. */
    fun decodeWords(best: String): List<String?> = words(best).map { word -> word.takeIf { UciMove.parse(it) != null } }

    internal fun words(best: String): List<String> = if (best.isEmpty()) emptyList() else best.split(' ')
}
