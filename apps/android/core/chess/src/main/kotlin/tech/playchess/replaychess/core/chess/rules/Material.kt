package tech.playchess.replaychess.core.chess.rules

import kotlin.math.abs

/** The material of both sides in pawns. */
data class Material(val white: Int, val black: Int) {
    /** Null when it is equal. */
    val ahead: Side? get() = if (white > black) Side.WHITE else if (black > white) Side.BLACK else null
    val difference: Int get() = abs(white - black)

    operator fun get(side: Side): Int = if (side == Side.WHITE) white else black

    /** "+4 material" for the side that is ahead, else "". */
    fun label(side: Side): String = if (ahead == side) "+$difference material" else ""

    companion object {
        fun of(fen: String): Material {
            val pieces = Fen.placement(fen).values
            return Material(
                white = pieces.filter { it.side == Side.WHITE }.sumOf { it.kind.value },
                black = pieces.filter { it.side == Side.BLACK }.sumOf { it.kind.value },
            )
        }
    }
}
