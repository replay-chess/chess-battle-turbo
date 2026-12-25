package tech.playchess.replaychess.feature.review.compare

import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.ComparisonStatus
import tech.playchess.replaychess.core.data.model.DivergedBy
import tech.playchess.replaychess.core.data.model.LegendComparison
import tech.playchess.replaychess.core.data.model.LegendResult
import tech.playchess.replaychess.core.data.route.CompareTab
import kotlin.math.roundToInt

/** The words beside the board of a comparison, as on the web. */
internal object CompareText {
    data class Chances(val text: String, val isPending: Boolean = false)

    fun title(tab: CompareTab, name: String): String = when (tab) {
        CompareTab.Explanation -> "Explanation"
        CompareTab.YourMoves -> "Your Moves"
        CompareTab.LegendMoves -> "$name’s Moves"
        CompareTab.Practice -> "Practice"
    }

    /** Null when there is nothing to say: the member never left the path, or the opponent did. */
    fun chances(compare: LegendComparison): Chances? {
        if (compare.divergence?.by != DivergedBy.User || compare.status == ComparisonStatus.Failed) return null
        val chances = compare.evalAtDivergence
        return when {
            chances != null -> Chances(
                "Win chances after the split: you ${chances.userWin.roundToInt()}% · ${compare.legend.name} ${chances.legendWin.roundToInt()}%",
            )
            compare.analysisStatus == AnalysisStatus.Done -> Chances("Working out the win chances after the split…", isPending = true)
            else -> Chances("Win chances after the split appear when the game’s analysis finishes.")
        }
    }

    fun yourMoves(compare: LegendComparison): String {
        val split = compare.divergence?.takeIf { it.by == DivergedBy.User } ?: return "${compare.paragraph} ${compare.outcomeLine}"
        return "You left ${compare.legend.name}’s path on ${split.moveLabel}${split.userSan}. ${compare.outcomeLine}"
    }

    fun legendMoves(compare: LegendComparison): String {
        val name = compare.legend.name
        val winner = when (compare.legendResult) {
            LegendResult.WhiteWon -> Side.WHITE
            LegendResult.BlackWon -> Side.BLACK
            LegendResult.Draw, LegendResult.Unknown -> null
        }
        val end = if (winner == null) "drew" else if (winner == compare.you) "won" else "lost"
        val head = compare.legendTotalMoves?.let { "$name $end in $it ${if (it == 1) "move" else "moves"}." } ?: "$name $end this game."
        return "$head $name’s moves are in blue."
    }

    fun practice(compare: LegendComparison): String {
        val number = (compare.startPly + compare.practice.ply) / 2 + 1
        val more = if (compare.divergence?.by == DivergedBy.User) " and try ${compare.legend.name}’s move yourself." else "."
        return "Play on from move $number against the engine$more"
    }
}
