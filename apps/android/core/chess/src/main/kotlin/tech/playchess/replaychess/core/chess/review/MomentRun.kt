package tech.playchess.replaychess.core.chess.review

import tech.playchess.replaychess.core.chess.rules.PlayedMove
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove

/** A turning point of the game that the player looks at again. */
data class Moment(
    /** The player's move, counted from 0 at the start of the game. */
    val ply: Int,
    /** "17." or "17…". */
    val moveLabel: String,
    val playedSan: String,
    val grade: MoveGrade,
    val bestUci: String,
    val bestSan: String,
    /** The moves that count as found, in UCI. */
    val accept: List<String>,
    /** The best line from the position before the move, in UCI. */
    val line: List<String>,
)

enum class MomentPhase {
    ASK,

    /** After a wrong try. */
    TRIED,

    /** A plan was picked and its answer shows. */
    PLAN,
    FOUND,

    /** Found after a wrong try. */
    FOUND_LATER,
    REVEALED,

    /** The best line plays. */
    LINE,
    ;

    /** The player may still answer. */
    val isAsking: Boolean get() = this == ASK || this == TRIED || this == PLAN
}

/** "What were you considering?" */
enum class PlanChoice(val key: String, val label: String) {
    ATTACK("attack", "Attack"),
    DEFEND("defend", "Defend"),
    TRADE("trade", "Trade"),
    IMPROVE("improve", "Improve a Piece"),
    UNSURE("unsure", "Not Sure"),
}

/** How a moment ended; the first ending counts. */
enum class MomentOutcome(val key: String) {
    FOUND("found"),
    FOUND_LATER("found_retry"),
    REVEALED("revealed"),
}

/** What the board shows in a phase of a moment. */
data class MomentBoard(
    val fen: String,
    val lastMove: Pair<Square, Square>?,
    val check: Square?,
    /** On the target of [lastMove]. */
    val badge: MoveGrade?,
    /** The engine's move, in the colour of "best". */
    val arrow: Pair<Square, Square>?,
    /** The two squares of the wrong try, in the colour of an error. */
    val rings: List<Square>,
    /** The square of the move that was found, in green. */
    val found: Square?,
    /** The side that may move, only while the moment asks. */
    val mover: Side?,
    /** Over the board and for the screen reader. */
    val label: String,
    /** The position whose evaluation the bar shows. */
    val evalPosition: Int,
)

/** One moment as the player goes through it. It never changes: every function gives the next state. */
data class MomentRun(
    val game: ReviewLine,
    val moment: Moment,
    val phase: MomentPhase = MomentPhase.ASK,
    /** Wrong tries. */
    val wrongs: Int = 0,
    /** The last wrong try. */
    val tried: PlayedMove? = null,
    /** The move that counted; it stays while the best line plays. */
    val accepted: PlayedMove? = null,
    val plan: PlanChoice? = null,
    val outcome: MomentOutcome? = null,
    /** Plies of the best line on the board in [MomentPhase.LINE]. */
    val linePlies: Int = 0,
) {
    private val position: Int get() = moment.ply.coerceIn(0, game.size)
    private val before: String get() = game.fenAt(position)

    /** The best line; it ends at a move that cannot be played. */
    val line: List<PlayedMove> get() = PlayedMove.line(before, moment.line)

    /** Whether [accepted] is the engine's own choice, and not one that is as good. */
    val isBest: Boolean get() = accepted?.uci.equals(moment.bestUci, ignoreCase = true)

    /** All tries, for the server; it counts to 50. */
    val attempts: Int get() = (if (accepted != null) wrongs + 1 else wrongs).coerceAtMost(MAX_ATTEMPTS)

    /** The best line still has moves to play, one every [LINE_STEP_MILLIS]. */
    val isLinePlaying: Boolean get() = phase == MomentPhase.LINE && linePlies < line.size

    /** Judges a move of the player. The same object when nothing is asked or the move is not legal. */
    fun play(uci: String): MomentRun {
        val move = (if (phase.isAsking) PlayedMove.of(before, uci) else null) ?: return this
        if (moment.accept.none { it.equals(move.uci, ignoreCase = true) }) return copy(phase = MomentPhase.TRIED, wrongs = wrongs + 1, tried = move)
        val isFirst = wrongs == 0
        return copy(
            phase = if (isFirst) MomentPhase.FOUND else MomentPhase.FOUND_LATER,
            accepted = move,
            tried = null,
            outcome = outcome ?: if (isFirst) MomentOutcome.FOUND else MomentOutcome.FOUND_LATER,
        )
    }

    /** Picks a plan; the same one again takes it back. */
    fun pick(plan: PlanChoice): MomentRun = when {
        !phase.isAsking -> this
        this.plan == plan -> copy(plan = null, phase = if (tried != null) MomentPhase.TRIED else MomentPhase.ASK)
        else -> copy(plan = plan, phase = MomentPhase.PLAN)
    }

    fun reveal(): MomentRun =
        if (phase.isAsking) copy(phase = MomentPhase.REVEALED, outcome = outcome ?: MomentOutcome.REVEALED) else this

    /** Starts the best line; [skipToEnd] for a device with reduced motion. */
    fun showLine(skipToEnd: Boolean = false): MomentRun =
        if (phase.isAsking) this else copy(phase = MomentPhase.LINE, linePlies = if (skipToEnd) line.size else 0)

    /** The next move of the best line. */
    fun step(): MomentRun = if (isLinePlaying) copy(linePlies = linePlies + 1) else this

    val board: MomentBoard
        get() {
            val number = game.numberAt(position)
            val base = MomentBoard(
                fen = before,
                lastMove = game.moveBefore(position)?.squares,
                check = game.checkAt(position),
                badge = null,
                arrow = null,
                rings = emptyList(),
                found = null,
                mover = null,
                label = "Before move $number · ${game.sideAt(position).label} to move",
                evalPosition = position,
            )
            return when (phase) {
                MomentPhase.LINE -> lineBoard(base, number)
                MomentPhase.FOUND, MomentPhase.FOUND_LATER -> foundBoard(base)
                MomentPhase.REVEALED -> revealedBoard(base)
                MomentPhase.ASK, MomentPhase.TRIED, MomentPhase.PLAN -> base.copy(
                    rings = tried?.takeIf { phase == MomentPhase.TRIED }?.let { listOf(it.from, it.to) }.orEmpty(),
                    mover = game.sideAt(position),
                )
            }
        }

    private val bestArrow: Pair<Square, Square>? get() = UciMove.parse(moment.bestUci.lowercase())?.let { it.from to it.to }

    private fun lineBoard(base: MomentBoard, number: Int): MomentBoard {
        val shown = line.take(linePlies)
        val last = shown.lastOrNull() ?: return base.copy(label = "Best line from move $number")
        val label = "Best line · ${shown.joinToString(" ") { it.san }}"
        return base.copy(fen = last.fen, lastMove = last.squares, check = last.checkSquare, label = label)
    }

    private fun foundBoard(base: MomentBoard): MomentBoard {
        val move = accepted ?: return base
        return base.copy(
            fen = move.fen,
            lastMove = move.squares,
            check = move.checkSquare,
            badge = MoveGrade.BEST.takeIf { isBest },
            arrow = if (isBest) null else bestArrow,
            found = move.to,
            label = "You found ${move.san}",
        )
    }

    private fun revealedBoard(base: MomentBoard): MomentBoard {
        val played = game.moves.getOrNull(position)
        return base.copy(
            fen = game.fenAt(position + 1),
            lastMove = played?.squares,
            check = game.checkAt(position + 1),
            badge = moment.grade.takeIf { played != null },
            arrow = bestArrow,
            label = "After ${moment.moveLabel}${moment.playedSan} · arrow shows ${moment.bestSan}",
            evalPosition = position + 1,
        )
    }

    /** "Moment 1 of 3 · Move 17"; [index] counts from 0. */
    fun header(index: Int, total: Int): String = "Moment ${index + 1} of $total · Move ${game.numberAt(position)}"

    /** What to say about the last wrong try. */
    val triedText: String? get() = tried?.let { "Not quite: ${it.san} isn’t the move here. Try again, or reveal the answer." }

    val foundText: String?
        get() = accepted?.let {
            val found = if (isBest) "${moment.bestSan} is the engine’s move" else "${it.san} is as good as the engine’s ${moment.bestSan}"
            "You found it: $found. In the game you played ${moment.playedSan}."
        }

    /** "You played 17.b3 · Inaccuracy". */
    val playedText: String get() = "You played ${moment.moveLabel}${moment.playedSan} · ${moment.grade.label}"

    /** "Best was Qc1 · green arrow". */
    val bestText: String get() = "Best was ${moment.bestSan} · green arrow"

    companion object {
        /** Between two moves of the best line. */
        const val LINE_STEP_MILLIS = 600L

        private const val MAX_ATTEMPTS = 50
        private val PlayedMove.squares get() = from to to

        /** Where "Start Review" goes: to the saved moment, or to the first one after the walk was finished. */
        fun resumeIndex(savedIndex: Int?, isCompleted: Boolean, moments: Int): Int =
            if (savedIndex == null || isCompleted || moments <= 0) 0 else savedIndex.coerceIn(0, moments - 1)

        /** The first moment without an ending; null when all have one. */
        fun firstOpen(outcomes: List<MomentOutcome?>): Int? = outcomes.indexOf(null).takeIf { it >= 0 }
    }
}
