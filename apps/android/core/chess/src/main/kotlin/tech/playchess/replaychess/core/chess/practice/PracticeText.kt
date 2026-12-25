package tech.playchess.replaychess.core.chess.practice

import tech.playchess.replaychess.core.chess.bot.HintArrow
import tech.playchess.replaychess.core.chess.bot.HintView
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.chess.rules.chessOrNull

/** What the practice screen says. The opponent is always "Engine 1400", never the name of the program. */
object PracticeText {
    const val STARTING = "Starting the engine"
    const val FAILED = "Engine didn’t start."
    const val THINKING = "Engine thinking…"
    const val VIEWING = "Viewing an earlier move. Play from the live position."
    const val OFFLINE = "Offline. The engine still works; hints from the coach are unavailable."

    fun intro(elo: Int, game: PracticeGame): String {
        val opponent = "Engine $elo plays ${game.human.opposite.label}."
        val isWaitingForFirstMove = game.isEngineFirst && game.line.size == 0
        return if (isWaitingForFirstMove) "$opponent The engine moves first." else "$opponent Untimed and unrated; take back as often as you like."
    }

    fun ready(human: Side): String = "Engine ready · your move as ${human.label}"

    /**
     * The hint of [level] 1 or 2; null when [bestUci] does not move a piece of the side to move. [coachText] takes the place of
     * the words, not of the arrow.
     */
    fun hint(level: Int, fen: String, bestUci: String, coachText: String? = null): HintView? {
        val best = UciMove.parse(bestUci) ?: return null
        val chess = chessOrNull(fen) ?: return null
        val piece = chess[best.from]?.takeIf { it.side == chess.turn } ?: return null
        val look = "Hint: look at your ${piece.kind.label} on ${best.from}."
        return if (level == 1) {
            HintView(level, coachText ?: look, null)
        } else {
            HintView(level, coachText ?: "$look The arrow shows where it goes.", HintArrow(best.from, best.to))
        }
    }
}
