package tech.playchess.replaychess.core.chess.game

/** Moves with their numbers in running text. */
object MoveText {
    /** "11.Bxb5+" or "11…Nbd7"; ply 1 is White's first move of the whole game. */
    fun numbered(absolutePly: Int, san: String): String =
        "${(absolutePly - 1) / 2 + 1}${if (absolutePly % 2 == 1) "." else "…"}$san"

    /** The toast after an undo. [firstPly] is the absolute ply of the first move taken back. */
    fun tookBack(sans: List<String>, firstPly: Int): String =
        if (sans.isEmpty()) {
            "Took back your last move."
        } else {
            "Took back ${sans.mapIndexed { index, san -> numbered(firstPly + index, san) }.joinToString(" and ")}."
        }
}
