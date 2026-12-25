package tech.playchess.replaychess.feature.game.copy

import tech.playchess.replaychess.core.board.game.RcResultOutcome
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.feature.game.model.GameStage

/** What TalkBack says when the game changes (docs/native/analysis/03 section 15). */
internal object GameSpeech {
    const val LOW_TIME = "Ten seconds left on your clock."

    private val MOVE = Regex("([KQRBN])?([a-h])?([1-8])?(x)?([a-h][1-8])(?:=([QRBN]))?")

    /** "knight takes f3, check" */
    fun san(san: String): String {
        val core = san.filter { it !in "+#!?" }
        val end = if ('#' in san) ", checkmate" else if ('+' in san) ", check" else ""
        if (core == "O-O-O") return "castles queenside$end"
        if (core == "O-O") return "castles kingside$end"
        val (kind, file, rank, takes, to, promotion) = (MOVE.matchEntire(core) ?: return core + end).destructured
        val words = listOf(piece(kind), file + rank, if (takes.isEmpty()) "" else "takes", to).filter(String::isNotEmpty).joinToString(" ")
        return words + (if (promotion.isEmpty()) "" else ", promotes to ${piece(promotion)}") + end
    }

    private fun piece(letter: String): String = when (letter) {
        "K" -> "king"
        "Q" -> "queen"
        "R" -> "rook"
        "B" -> "bishop"
        "N" -> "knight"
        else -> ""
    }

    fun move(san: String, by: Side, seats: Seats): String =
        "${if (!seats.isSpectator && by == seats.me) "You" else seats.names[by]}: ${san(san)}."

    /** The button "More" names what matters in its menu. */
    fun more(wayOut: GameStage.Question?, isSoundOn: Boolean): String {
        val end = when (wayOut) {
            GameStage.Question.Abort -> "Abort Game, "
            GameStage.Question.Resign -> "Resign, "
            else -> ""
        }
        return "More: ${end}Flip Board, Sound ${if (isSoundOn) "on" else "off"}, Board settings"
    }

    fun ended(result: ResultText): String {
        val heading = if (result.outcome == RcResultOutcome.Watched) "" else "${result.heading}. "
        return "Game over. $heading${result.title}. ${result.method}."
    }
}
