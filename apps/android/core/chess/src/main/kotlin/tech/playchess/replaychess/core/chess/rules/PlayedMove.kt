package tech.playchess.replaychess.core.chess.rules

/** A move and the position it leads to: one step of a line that the board shows. */
data class PlayedMove(
    val move: Move,
    val fen: String,
    /** The king that this move attacks. */
    val checkSquare: Square?,
) {
    val from: Square get() = move.from
    val to: Square get() = move.to
    val san: String get() = move.san
    val uci: String get() = move.uci

    companion object {
        /** Null when the move is not legal, when the position cannot be read, or when a promotion does not name its piece. */
        fun of(fen: String, uci: String): PlayedMove? {
            val wanted = UciMove.parse(uci.trim().lowercase()) ?: return null
            val chess = chessOrNull(fen) ?: return null
            return chess.step(wanted)
        }

        /** Plays [ucis] one after the other. The list is shorter than [ucis] when a move is not legal. */
        fun line(fen: String, ucis: List<String>): List<PlayedMove> {
            val chess = chessOrNull(fen) ?: return emptyList()
            val steps = ArrayList<PlayedMove>(ucis.size)
            for (uci in ucis) {
                steps += UciMove.parse(uci.trim().lowercase())?.let { chess.step(it) } ?: break
            }
            return steps
        }

        private fun Chess.step(wanted: UciMove): PlayedMove? {
            val move = play(wanted) ?: return null
            return PlayedMove(move, fen, if (isCheck) king(turn) else null)
        }
    }
}

/** Null when [fen] is not a position. */
internal fun chessOrNull(fen: String): Chess? = try {
    Chess(fen)
} catch (_: FenException) {
    null
}
