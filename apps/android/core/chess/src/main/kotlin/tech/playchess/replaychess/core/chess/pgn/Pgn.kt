package tech.playchess.replaychess.core.chess.pgn

import tech.playchess.replaychess.core.chess.rules.EndMethod
import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.chess.rules.GameEnd
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.TimeControl
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/** Everything a PGN file says about a finished game. */
data class PgnGame(
    val line: GameLine,
    /** "Replay Chess · Bot game"; see [Pgn.event]. */
    val event: String,
    /** The address of the game page. */
    val site: String,
    val startedAt: Instant,
    val white: String,
    val black: String,
    /** Null while the game runs. */
    val end: GameEnd?,
    /** Null: untimed. */
    val timeControl: TimeControl?,
    /** What the mover had left after each ply; written only when there is one for every move. */
    val clocksMillis: List<Long> = emptyList(),
    val eco: String? = null,
    val opening: String? = null,
    val whiteElo: Int? = null,
    val blackElo: Int? = null,
)

/** Writes the PGN the server writes (`packages/game-core/src/pgn.ts`), for a game that is only on this phone. */
object Pgn {
    private const val WIDTH = 80
    private val DATE = DateTimeFormatter.ofPattern("yyyy.MM.dd").withZone(ZoneOffset.UTC)

    /** [mode] is `GameSnapshot.mode`. */
    fun event(mode: String): String = "Replay Chess · " + when (mode) {
        "BOT" -> "Bot game"
        "FRIEND" -> "Friend game"
        "TOURNAMENT" -> "Tournament game"
        else -> "Online game"
    }

    fun write(game: PgnGame): String {
        val result = resultToken(game.end)
        val control = game.timeControl
        val tags = buildList {
            add("Event" to game.event)
            add("Site" to game.site)
            add("Date" to DATE.format(game.startedAt))
            add("White" to game.white)
            add("Black" to game.black)
            add("Result" to result)
            add("TimeControl" to (control?.let { "${it.initialSeconds}+${it.incrementSeconds}" } ?: "-"))
            game.end?.let { add("Termination" to termination(it.method)) }
            if (!Fen.isInitial(game.line.startFen)) {
                add("SetUp" to "1")
                add("FEN" to game.line.startFen)
            }
            game.eco?.takeIf { it.isNotEmpty() }?.let { add("ECO" to it) }
            game.opening?.takeIf { it.isNotEmpty() }?.let { add("Opening" to it) }
            game.whiteElo?.let { add("WhiteElo" to "$it") }
            game.blackElo?.let { add("BlackElo" to "$it") }
        }
        val header = tags.joinToString("\n") { (name, value) -> "[$name \"${escape(value)}\"]" }
        return "$header\n\n${wrap(moveTokens(game.line, game.clocksMillis) + result)}\n"
    }

    private fun escape(value: String): String = value.replace("\\", "\\\\").replace("\"", "\\\"")

    /** "1-0", "0-1", "1/2-1/2", or "*" without a result. */
    fun resultToken(end: GameEnd?): String = when {
        end == null || end.method == EndMethod.ABORTED -> "*"
        end.winner == Side.WHITE -> "1-0"
        end.winner == Side.BLACK -> "0-1"
        else -> "1/2-1/2"
    }

    fun termination(method: EndMethod): String = when (method) {
        EndMethod.TIMEOUT, EndMethod.TIMEOUT_VS_INSUFFICIENT -> "Time forfeit"
        EndMethod.ABANDONED, EndMethod.ABORTED -> "Abandoned"
        else -> "Normal"
    }

    /** "0:04:58.3", rounded down. */
    fun clockComment(millis: Long): String {
        val tenths = maxOf(0, millis / 100)
        val seconds = tenths / 10
        val minutes = (seconds % 3_600 / 60).toString().padStart(2, '0')
        return "${seconds / 3_600}:$minutes:${(seconds % 60).toString().padStart(2, '0')}.${tenths % 10}"
    }

    /** One text per ply: "10. Nxb5 {[%clk 0:04:58.3]}", then "10... Nbd7 {…}", or "Nbd7" without clocks. */
    fun moveTokens(line: GameLine, clocksMillis: List<Long> = emptyList()): List<String> {
        val hasClocks = clocksMillis.isNotEmpty() && clocksMillis.size == line.size
        return line.moves.mapIndexed { index, move ->
            val ply = line.startPly + index
            val number = ply / 2 + 1
            buildString {
                if (move.side == Side.WHITE) append(number).append(". ")
                if (move.side == Side.BLACK && (hasClocks || index == 0)) append(number).append("... ")
                append(move.san)
                if (hasClocks) append(" {[%clk ").append(clockComment(clocksMillis[index])).append("]}")
            }
        }
    }

    /** Lines of at most 80 characters that never part a move from its number or its clock. */
    private fun wrap(tokens: List<String>): String = buildString {
        var width = 0
        for (token in tokens) {
            if (width > 0 && width + 1 + token.length > WIDTH) {
                append('\n')
                width = 0
            } else if (width > 0) {
                append(' ')
                width++
            }
            append(token)
            width += token.length
        }
    }
}
