package tech.playchess.replaychess.core.chess.rules

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/**
 * How a game ended. [wire] is the lower-case name of the socket and of `complete`; the stored games of the HTTP API use the
 * same words in upper case. A word this version does not know reads as [UNKNOWN].
 */
@Serializable
enum class EndMethod(val wire: String) {
    @SerialName("checkmate")
    CHECKMATE("checkmate"),

    @SerialName("resignation")
    RESIGNATION("resignation"),

    @SerialName("timeout")
    TIMEOUT("timeout"),

    @SerialName("timeout_vs_insufficient")
    TIMEOUT_VS_INSUFFICIENT("timeout_vs_insufficient"),

    @SerialName("stalemate")
    STALEMATE("stalemate"),

    @SerialName("threefold")
    THREEFOLD("threefold"),

    @SerialName("fifty_move")
    FIFTY_MOVE("fifty_move"),

    @SerialName("insufficient_material")
    INSUFFICIENT_MATERIAL("insufficient_material"),

    @SerialName("agreement")
    AGREEMENT("agreement"),

    @SerialName("abandoned")
    ABANDONED("abandoned"),

    @SerialName("aborted")
    ABORTED("aborted"),

    @SerialName("unknown")
    UNKNOWN("unknown"),
    ;

    /** The board alone proves this end. */
    val isOnBoard: Boolean
        get() = this == CHECKMATE || this == STALEMATE || this == INSUFFICIENT_MATERIAL || this == THREEFOLD || this == FIFTY_MOVE

    companion object {
        fun ofWire(wire: String): EndMethod = entries.firstOrNull { it.wire == wire.lowercase() } ?: UNKNOWN
    }
}

/** Who won and how. A null [winner] is a draw (or no result at all when the game was aborted). */
data class GameEnd(val method: EndMethod, val winner: Side?)

/** The end of the game on this board, if there is one: all five end the game by themselves, in this order. */
fun Chess.detectEnd(): GameEnd? = when {
    isCheckmate -> GameEnd(EndMethod.CHECKMATE, turn.opposite)
    isStalemate -> GameEnd(EndMethod.STALEMATE, null)
    isInsufficientMaterial -> GameEnd(EndMethod.INSUFFICIENT_MATERIAL, null)
    isThreefoldRepetition -> GameEnd(EndMethod.THREEFOLD, null)
    isFiftyMoves -> GameEnd(EndMethod.FIFTY_MOVE, null)
    else -> null
}

/** Whether [side] has more than a bare king, a king and a knight, or a king and a bishop: enough to win on time. */
fun canWinOnTime(fen: String, side: Side): Boolean {
    val kinds = Fen.placement(fen).values.filter { it.side == side && it.kind != PieceKind.KING }.map { it.kind }
    return kinds.size >= 2 || kinds.any { it != PieceKind.KNIGHT && it != PieceKind.BISHOP }
}

/** The result when [flagged] runs out of time: a win for the other side, or a draw when that side cannot win. */
fun flagOutcome(fen: String, flagged: Side): GameEnd {
    val other = flagged.opposite
    return if (canWinOnTime(fen, other)) GameEnd(EndMethod.TIMEOUT, other) else GameEnd(EndMethod.TIMEOUT_VS_INSUFFICIENT, null)
}
