package tech.playchess.replaychess.core.board

/** Test tags of the board, for UI tests of every feature that shows one. */
object BoardTags {
    const val BOARD = "board"

    /** The tag of a square, such as `square-e4`. */
    fun square(name: String): String = "square-$name"
}
