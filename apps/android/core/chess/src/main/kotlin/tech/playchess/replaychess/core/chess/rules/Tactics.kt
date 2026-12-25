package tech.playchess.replaychess.core.chess.rules

import kotlin.math.max

/** Facts of a position that a sentence can name: loose pieces, forks, pins and what an exchange wins. */
object Tactics {
    /** [pinned] cannot leave without giving up [behind], a king or a queen. */
    data class Pin(val pinner: Square, val pinned: Square, val behind: Square, val isAbsolute: Boolean)

    /**
     * What the side to move wins at least when it starts to capture on [square]: both sides take back with their cheapest piece
     * and stop when going on would cost them. En passant is no part of it.
     */
    fun exchange(chess: Chess, square: Square): Int = exchangeOn(chess.copy(), square)

    private fun exchangeOn(chess: Chess, square: Square): Int {
        val capture = chess.attackers(square, chess.turn).sorted()
            .flatMap { chess.legalMoves(it) }
            .filter { it.to == square && it.isCapture && !it.isEnPassant && (it.promotion == null || it.promotion == PieceKind.QUEEN) }
            .minByOrNull { it.piece.value } ?: return 0
        chess.play(UciMove(capture.from, capture.to, capture.promotion))
        val answer = exchangeOn(chess, square)
        chess.undo()
        return max(0, gainOf(capture) - answer)
    }

    private fun gainOf(move: Move): Int = (move.captured?.value ?: 0) + (move.promotion?.let { it.value - PieceKind.PAWN.value } ?: 0)

    /** What the move wins when the other side answers with the best exchange on its square. Null when it is not legal. */
    fun exchangeGain(fen: String, uci: String): Int? {
        val chess = chessOrNull(fen) ?: return null
        val move = chess.play(uci) ?: return null
        return gainOf(move) - exchangeOn(chess, move.to)
    }

    /** A piece, but no king, that its own side does not guard. */
    fun isUndefended(chess: Chess, square: Square): Boolean {
        val piece = chess[square] ?: return false
        return piece.kind != PieceKind.KING && !chess.isAttacked(square, piece.side)
    }

    /** The pieces from a knight up, and the king, that the piece on [square] attacks. */
    fun forkTargets(chess: Chess, square: Square): List<Square> {
        val side = chess[square]?.side ?: return emptyList()
        return Square.all.filter { target ->
            val piece = chess[target]
            piece != null && piece.side != side && (piece.kind == PieceKind.KING || piece.kind.value >= PieceKind.KNIGHT.value) &&
                square in chess.attackers(target, side)
        }
    }

    /** All pins, in the order of the squares. */
    fun pins(chess: Chess): List<Pin> = Square.all.flatMap { square ->
        val pinner = chess[square]
        linesOf(pinner?.kind).mapNotNull { (files, ranks) -> pinOn(chess, square, files, ranks) }
    }

    private fun pinOn(chess: Chess, pinner: Square, files: Int, ranks: Int): Pin? {
        val side = chess[pinner]?.side
        val line = generateSequence(pinner.offset(files, ranks)) { it.offset(files, ranks) }.filter { chess[it] != null }.take(2).toList()
        if (line.size < 2) return null
        val pinned = chess[line[0]] ?: return null
        val behind = chess[line[1]] ?: return null
        val isAbsolute = behind.kind == PieceKind.KING
        val isRelative = behind.kind == PieceKind.QUEEN && pinned.kind.value < PieceKind.QUEEN.value
        val isPin = pinned.side != side && behind.side == pinned.side && (isAbsolute || isRelative)
        return if (isPin) Pin(pinner, line[0], line[1], isAbsolute) else null
    }

    private fun linesOf(kind: PieceKind?) = when (kind) {
        PieceKind.QUEEN -> STRAIGHT + DIAGONAL
        PieceKind.ROOK -> STRAIGHT
        PieceKind.BISHOP -> DIAGONAL
        else -> emptyList()
    }

    private val STRAIGHT = listOf(1 to 0, -1 to 0, 0 to 1, 0 to -1)
    private val DIAGONAL = listOf(1 to 1, 1 to -1, -1 to 1, -1 to -1)
}
