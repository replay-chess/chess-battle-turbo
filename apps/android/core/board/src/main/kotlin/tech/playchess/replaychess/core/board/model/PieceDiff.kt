package tech.playchess.replaychess.core.board.model

import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.chess.rules.Piece
import tech.playchess.replaychess.core.chess.rules.PieceKind
import tech.playchess.replaychess.core.chess.rules.Square
import kotlin.math.abs

/** A piece that keeps its [id] while it moves over the board. */
data class PlacedPiece(
    val id: String,
    val piece: Piece,
    val square: Square,
    /** Where it slides from. Null: it did not move. */
    val from: Square? = null,
    /** What it looks like until it arrives: the pawn of a promotion. */
    val fromPiece: Piece? = null,
)

/** [removed]: pieces that left the board, also the pawn of an en passant. They fade out. */
class PieceDiff(val pieces: List<PlacedPiece>, val removed: List<PlacedPiece>)

/** The pieces of a position, each named after its square. */
fun placedPieces(fen: String): List<PlacedPiece> =
    Fen.placement(fen).map { (square, piece) -> PlacedPiece("${piece.fenLetter}@$square", piece, square) }

/**
 * Finds the pieces of [before] again in the position [fen], `diffPieces` of the web. The known [move] decides when there is
 * more than one way; castling also moves the nearest rook, and a promotion keeps the id of its pawn. [generation] makes the
 * ids of pieces that were not there before unique.
 */
fun diffPieces(before: List<PlacedPiece>, fen: String, move: Pair<Square, Square>? = null, generation: Int = 0): PieceDiff {
    val wanted = Fen.placement(fen).toList()
    val free = before.toMutableList<PlacedPiece?>()
    val found = arrayOfNulls<PlacedPiece>(wanted.size)

    fun take(index: Int, old: Int) {
        val (square, piece) = wanted[index]
        val from = free[old]!!
        free[old] = null
        found[index] = PlacedPiece(
            id = from.id,
            piece = piece,
            square = square,
            from = from.square.takeIf { it != square },
            fromPiece = from.piece.takeIf { it != piece },
        )
    }

    // 1. Everything that stayed.
    wanted.forEachIndexed { index, (square, piece) ->
        val old = free.indexOfFirst { it != null && it.square == square && it.piece == piece }
        if (old >= 0) take(index, old)
    }
    // 2. The move we know, also when the pawn turned into a piece.
    if (move != null) {
        val index = wanted.indices.firstOrNull { found[it] == null && wanted[it].first == move.second } ?: -1
        val old = free.indexOfFirst { it?.square == move.first }
        if (index >= 0 && old >= 0) {
            val piece = wanted[index].second
            val was = free[old]!!.piece
            if (was == piece || (was.side == piece.side && was.kind == PieceKind.PAWN)) take(index, old)
        }
    }
    // 3. The same piece from the nearest square: the rook of a castling, moves we were not told, jumps over many moves.
    wanted.forEachIndexed { index, (square, piece) ->
        if (found[index] != null) return@forEachIndexed
        val old = free.indices.filter { free[it]?.piece == piece }.minByOrNull { distance(free[it]!!.square, square) }
        if (old != null) take(index, old)
    }
    // 4. A pawn of the same colour that went missing close by: a promotion we were not told.
    wanted.forEachIndexed { index, (square, piece) ->
        if (found[index] != null) return@forEachIndexed
        val old = free.indices
            .filter { free[it]?.piece == Piece(piece.side, PieceKind.PAWN) && distance(free[it]!!.square, square) <= 2 }
            .minByOrNull { distance(free[it]!!.square, square) }
        if (old != null) take(index, old)
    }
    // 5. New pieces appear where they are.
    val pieces = wanted.mapIndexed { index, (square, piece) ->
        found[index] ?: PlacedPiece("${piece.fenLetter}@$square#$generation", piece, square)
    }
    return PieceDiff(pieces, free.filterNotNull())
}

private fun distance(a: Square, b: Square): Int = abs(a.file - b.file) + abs(a.rank - b.rank)
