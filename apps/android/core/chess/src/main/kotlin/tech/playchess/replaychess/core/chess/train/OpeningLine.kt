package tech.playchess.replaychess.core.chess.train

import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.PlayedMove
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.chessOrNull
import tech.playchess.replaychess.core.chess.rules.splitMoves

/** An opening with its moves from the start position: what the drill plays. */
data class OpeningLine(
    val name: String,
    val startFen: String,
    /** The side the player learns. */
    val side: Side,
    val steps: List<Step>,
    /** By move: why it is played. */
    val ideas: List<String?>,
    /** Shown before the first move. */
    val intro: String = "",
) {
    data class Step(val uci: String, val san: String, val fen: String)

    /** Shorter lines have nothing to learn. */
    val isDrillable: Boolean get() = steps.size >= MIN_DRILL_PLIES

    fun isPlayersPly(ply: Int): Boolean = (ply % 2 == 0) == (side == Side.WHITE)

    /** "Italian Game" gives "Italian", "Sicilian Defense: Najdorf Variation" gives "Sicilian". */
    val shortName: String
        get() {
            val family = name.substringBefore(':').trim()
            return family.replace(FAMILY_WORD, "").trim().ifEmpty { family }
        }

    /** The idea of the last of [ply] moves; the introduction before the first. */
    fun ideaAfter(ply: Int): String = if (ply <= 0) intro else ideas.getOrNull(ply - 1).orEmpty()

    enum class Error { EMPTY, ILLEGAL_MOVE, NOT_AN_EXTENSION }

    class LineException(val error: Error, message: String) : IllegalArgumentException(message)

    companion object {
        const val MIN_DRILL_PLIES = 4

        /** The idea of a move of the opening itself that has no note. */
        const val BOOK_MOVE = "Book move."

        private val FAMILY_WORD = Regex("""\s+(Game|Opening|Defense|Defence)$""", RegexOption.IGNORE_CASE)
        private val MOVE_NUMBER = Regex("""^\d+\.(\.\.)?$""")
        private val GLUED_NUMBER = Regex("""(\d+)\.(\.\.)?""")
        private val RESULTS = setOf("1-0", "0-1", "1/2-1/2", "*")

        /**
         * The line of a row of the opening catalogue. [pgn] is the opening itself and decides the [side]: the one that made its
         * last move. [drillLine] may go on from there.
         *
         * @throws LineException
         */
        fun build(name: String, pgn: String, drillLine: String? = null, notes: List<String?> = emptyList(), intro: String = ""): OpeningLine {
            val book = replaySans(sansOf(pgn))
            if (book.isEmpty()) throw LineException(Error.EMPTY, "the opening has no moves")
            val drill = splitMoves(drillLine.orEmpty())
            if (drill.isNotEmpty() && drill.take(book.size) != book.map { it.uci }) {
                throw LineException(Error.NOT_AN_EXTENSION, "the drill does not start with the moves of the opening")
            }
            val steps = if (drill.isEmpty()) book else replayUcis(drill)
            return OpeningLine(
                name = name,
                startFen = INITIAL_FEN,
                side = if (book.size % 2 == 1) Side.WHITE else Side.BLACK,
                steps = steps,
                ideas = steps.indices.map { i ->
                    notes.getOrNull(i)?.takeIf { it.isNotBlank() } ?: BOOK_MOVE.takeIf { i < book.size }
                },
                intro = intro,
            )
        }

        /** The moves of a PGN without headers, comments, variations, glyphs, numbers and the result. */
        fun sansOf(pgn: String): List<String> {
            var text = pgn
                .replace(Regex("""^\s*\[[^\]]*]\s*$""", RegexOption.MULTILINE), " ")
                .replace(Regex("""\{[^}]*\}"""), " ")
                .replace(Regex(""";[^\n]*"""), " ")
            // Variations can be inside one another: the innermost goes first.
            while (true) {
                val without = text.replace(Regex("""\([^()]*\)"""), " ")
                if (without == text) break
                text = without
            }
            return splitMoves(text.replace(Regex("""\$\d+"""), " ").replace(GLUED_NUMBER, "$1.$2 "))
                .filter { !MOVE_NUMBER.matches(it) && it !in RESULTS }
                .map { it.trimEnd('!', '?') }
        }

        /** @throws LineException */
        fun replaySans(sans: List<String>, startFen: String = INITIAL_FEN): List<Step> {
            val chess = chessOrNull(startFen) ?: throw LineException(Error.ILLEGAL_MOVE, "$startFen is not a position")
            return sans.mapIndexed { i, san ->
                val move = chess.playSan(san) ?: throw LineException(Error.ILLEGAL_MOVE, "move ${i + 1} ($san) is not legal")
                Step(move.uci, move.san, chess.fen)
            }
        }

        /** @throws LineException */
        fun replayUcis(ucis: List<String>, startFen: String = INITIAL_FEN): List<Step> {
            val line = PlayedMove.line(startFen, ucis)
            if (line.size < ucis.size) {
                throw LineException(Error.ILLEGAL_MOVE, "move ${line.size + 1} (${ucis[line.size]}) is not legal")
            }
            return line.map { Step(it.uci, it.san, it.fen) }
        }

        /** "1.e4 e5 2.Nf3 Nc6" for a line that starts with White's first move. */
        fun format(sans: List<String>): String =
            sans.withIndex().joinToString(" ") { (i, san) -> if (i % 2 == 0) "${i / 2 + 1}.$san" else san }
    }
}

enum class DrillVerdict {
    EXACT,

    /** Another move that leads to the position of the line. */
    TRANSPOSITION,
    WRONG,
    ;

    val isAccepted: Boolean get() = this != WRONG

    companion object {
        /** Judges [played] against the next [expected] step of a line. */
        fun of(played: PlayedMove, expected: OpeningLine.Step): DrillVerdict = when {
            played.uci == expected.uci.lowercase() -> EXACT
            Fen.epdOf(played.fen) == Fen.epdOf(expected.fen) -> TRANSPOSITION
            else -> WRONG
        }
    }
}
