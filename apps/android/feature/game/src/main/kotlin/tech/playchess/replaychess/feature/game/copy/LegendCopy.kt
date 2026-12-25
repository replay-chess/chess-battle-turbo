package tech.playchess.replaychess.feature.game.copy

import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.DivergedBy
import tech.playchess.replaychess.core.data.model.LegendGame
import tech.playchess.replaychess.core.data.model.LegendReveal
import tech.playchess.replaychess.core.data.model.LegendSummary
import tech.playchess.replaychess.core.data.model.LegendTeaser
import tech.playchess.replaychess.feature.game.model.GameOverModel

/** The words of a legend practice game (docs/native/analysis/10 part B). */
internal object LegendCopy {
    const val RESTART_TITLE = "Restart from the position?"
    const val RESTART_MESSAGE = "This game is discarded."
    const val SAVED = "Saved to your games. The coach reviews it when you finish."
    const val PAUSED = "Paused while the app was in the background"
    const val ASSISTS_NOTE = "Legend games start without them, as the legend had none."

    /** The position's own name when it fits into the bar, else the two players. */
    fun title(legend: LegendGame, position: String?): String =
        if (position != null && position.length <= 20) position else versus(legend)

    fun versus(legend: LegendGame): String = "${legend.heroName} vs ${legend.opponentName}"

    fun subtitle(legend: LegendGame, clock: String?): String = "${clock ?: "Untimed"} · practice · game ${legend.seriesNo}"

    fun study(playsAs: PlaysAs, toMove: Side): String =
        "You play ${playsAs.me} · ${toMove.label} to move. Moves are locked: plan your first move."

    fun opening(legend: LegendGame, memberMovesFirst: Boolean, isHero: Boolean): String {
        val hero = legend.heroName
        return when {
            isHero && memberMovesFirst -> "You play $hero from here. Clocks start once both sides have moved; Rematch swaps colours."
            isHero -> "You play $hero from here. The engine moves first."
            else -> "You play against $hero this time: the engine plays $hero’s side" +
                (if (memberMovesFirst) "." else " and moves first.") + " Rematch swaps colours."
        }
    }

    // After the game

    const val SAVED_OFFLINE = "Saved offline · the coach will review it when you’re back online"
    private const val TOO_SHORT = "Too short to review. Play a few more moves and the coach grades every one of them."

    data class Teaser(
        /** Null while the answer is on its way. */
        val head: String?,
        val body: String,
    )

    /** What the legend played here, and what the review will show. */
    fun teaser(reveal: LegendReveal?, hero: String, myMoves: Int, plies: Int, isOffline: Boolean): Teaser {
        val isShort = plies < GameOverModel.MINIMUM_PLIES
        val graded = if (myMoves == 1) "your move" else if (myMoves == 0) "the game" else "all $myMoves of your moves"
        val body = if (isShort) TOO_SHORT else "The full review grades $graded, marks the key moments and shows what to play instead."
        if (reveal == null) return Teaser(if (isOffline) SAVED_OFFLINE else null, body)
        val theirs = reveal.legendMoveSan
        if (myMoves == 0) {
            val head = if (theirs == null || reveal.teaserKey == LegendTeaser.OtherSide) {
                "You didn’t play a move this time."
            } else {
                "You didn’t play a move. $hero played $theirs here."
            }
            return Teaser(head, body)
        }
        val head = when (reveal.teaserKey) {
            LegendTeaser.Found -> "You found ${theirs ?: "the move"}, the move $hero played."
            LegendTeaser.Different -> {
                val played = "$hero played ${theirs ?: "a different move"} here."
                val mine = reveal.userFirstSan
                if (theirs == null || mine == null) played else "You played $mine. $played"
            }
            LegendTeaser.OtherSide -> "You played the other side this time."
            LegendTeaser.Graded, LegendTeaser.Unknown ->
                if (isShort) "The game ended before the coach had anything to grade." else "The coach grades every move of this game."
        }
        return Teaser(head, body)
    }

    /** "You matched Morphy for 2 of 3 moves, then left Morphy’s path with 12.Ba4 (Morphy played 12.O-O-O)." */
    fun comparison(c: LegendSummary): String {
        val name = c.legendName
        val d = c.divergence ?: return "You followed $name to the end."
        val mine = "${d.moveLabel}${d.userSan}"
        val theirs = "${d.moveLabel}${d.legendSan}"
        return when {
            d.by != DivergedBy.Opponent ->
                "You matched $name for ${c.matched} of ${c.compared} moves, then left $name’s path with $mine ($name played $theirs)."
            c.compared == 0 -> "The game left $name’s path on $mine before your first move (the original game went $theirs)."
            else -> "You matched $name for ${c.matched} of ${c.compared} moves before the game left $name’s path on $mine " +
                "(the original game went $theirs)."
        }
    }

    fun replay(c: LegendSummary): String? = c.divergence?.let { d ->
        "Replay from Move ${maxOf(1, d.moveLabel.takeWhile(Char::isDigit).toIntOrNull() ?: 1)}"
    }
}
