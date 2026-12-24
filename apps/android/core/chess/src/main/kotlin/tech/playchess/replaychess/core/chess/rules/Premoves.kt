package tech.playchess.replaychess.core.chess.rules

/**
 * Where a piece may be sent before it is your turn: every square its pattern reaches on an empty board, because pieces may
 * have moved by then. Checks are ignored. Castling counts while the right exists.
 */
object Premoves {
    private val KNIGHT_STEPS = listOf(1 to 2, 2 to 1, 2 to -1, 1 to -2, -1 to -2, -2 to -1, -2 to 1, -1 to 2)
    private val ROOK_STEPS = listOf(1 to 0, -1 to 0, 0 to 1, 0 to -1)
    private val BISHOP_STEPS = listOf(1 to 1, 1 to -1, -1 to 1, -1 to -1)

    fun destinations(fen: String, side: Side): Map<Square, List<Square>> {
        val castling = fen.split(' ').getOrNull(2) ?: "-"
        return Fen.placement(fen)
            .filterValues { it.side == side }
            .mapValues { (from, piece) -> destinations(from, piece, castling) }
            .filterValues { it.isNotEmpty() }
    }

    fun isPremove(fen: String, side: Side, move: UciMove): Boolean =
        destinations(fen, side)[move.from]?.contains(move.to) == true

    private fun destinations(from: Square, piece: Piece, castling: String): List<Square> = when (piece.kind) {
        PieceKind.KNIGHT -> KNIGHT_STEPS.mapNotNull { (files, ranks) -> from.offset(files, ranks) }
        PieceKind.KING -> (ROOK_STEPS + BISHOP_STEPS).mapNotNull { (files, ranks) -> from.offset(files, ranks) } +
            castlingSquares(from, piece.side, castling)
        PieceKind.PAWN -> pawnSquares(from, piece.side)
        PieceKind.ROOK -> lines(from, ROOK_STEPS)
        PieceKind.BISHOP -> lines(from, BISHOP_STEPS)
        PieceKind.QUEEN -> lines(from, ROOK_STEPS + BISHOP_STEPS)
    }

    private fun lines(from: Square, steps: List<Pair<Int, Int>>): List<Square> =
        steps.flatMap { (files, ranks) -> (1..7).mapNotNull { from.offset(files * it, ranks * it) } }

    private fun pawnSquares(from: Square, side: Side): List<Square> {
        val up = if (side == Side.WHITE) 1 else -1
        val isHome = from.rank == if (side == Side.WHITE) 1 else 6
        return listOfNotNull(
            from.offset(0, up),
            if (isHome) from.offset(0, 2 * up) else null,
            from.offset(-1, up),
            from.offset(1, up),
        )
    }

    private fun castlingSquares(from: Square, side: Side, castling: String): List<Square> {
        val rank = if (side == Side.WHITE) 0 else 7
        if (from != Square.at(4, rank)) return emptyList()
        val (king, queen) = if (side == Side.WHITE) 'K' to 'Q' else 'k' to 'q'
        return listOfNotNull(
            if (king in castling) Square.at(6, rank) else null,
            if (queen in castling) Square.at(2, rank) else null,
        )
    }
}

/** A pawn that reaches the last rank: the player must choose a piece first. It looks at the piece only, not at legality. */
fun isPromotionMove(fen: String, from: Square, to: Square): Boolean {
    val piece = Fen.placement(fen)[from] ?: return false
    return piece.kind == PieceKind.PAWN && to.rank == if (piece.side == Side.WHITE) 7 else 0
}
