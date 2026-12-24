package tech.playchess.replaychess.core.chess.review

import tech.playchess.replaychess.core.chess.rules.Side

/** A move in the list. */
data class ReviewedMove(val ply: Int, val san: String, val text: String, val grade: MoveGrade?)

data class ReviewRow(val number: Int, val white: ReviewedMove?, val black: ReviewedMove?)

data class GradeCount(val grade: MoveGrade, val you: Int, val opponent: Int)

/** The line of the evaluations. x goes from 0 to 1 over the whole game, [Point.y] from 0 to 1 is the viewer's chance to win. */
data class EvalGraph(val points: List<Point>, val ticks: List<Tick>) {
    data class Point(val x: Double, val y: Double)

    /** A move of the viewer that stands out; it sits at the position after the move. */
    data class Tick(val x: Double, val ply: Int, val grade: MoveGrade)
}

/** A finished game with what is known about its moves: everything that the move list, the board and the graph show. */
class GameGrades(val line: ReviewLine, val plies: GradedPlies?) {
    fun gradeAt(ply: Int): MoveGrade? = plies?.gradeAt(ply)

    fun evalAt(position: Int): StoredEval? = plies?.evalAt(position)

    fun bestAt(ply: Int): String? = plies?.bestAt(ply)

    /** The sentence next to the move. */
    fun reasonAt(ply: Int): String {
        val grade = gradeAt(ply)
        val eval = evalAt(ply)?.takeIf { it.isValid }
        if (grade == null || eval == null || ply > line.size) return MoveReason.UNGRADED
        return MoveReason.of(grade, line.fenAt(ply), bestAt(ply), eval, line.sideAt(ply))
    }

    private fun moveAt(ply: Int) = ReviewedMove(ply, line.moves[ply].san, line.textAt(ply), gradeAt(ply))

    val rows: List<ReviewRow>
        get() = line.moves.indices.map(::moveAt).groupBy { line.numberAt(it.ply) }.map { (number, moves) ->
            ReviewRow(
                number,
                white = moves.firstOrNull { line.sideAt(it.ply) == Side.WHITE },
                black = moves.firstOrNull { line.sideAt(it.ply) == Side.BLACK },
            )
        }

    /** The moves around [ply], as many as fit in the strip under the board of a phone. */
    fun strip(ply: Int, count: Int = 7): List<ReviewedMove> {
        if (line.size == 0) return emptyList()
        val last = minOf(line.size, maxOf(0, ply.coerceIn(0, line.size - 1) - count / 2) + count)
        return (maxOf(0, last - count) until last).map(::moveAt)
    }

    fun graph(viewer: Side): EvalGraph {
        val plies = plies ?: return EvalGraph(emptyList(), emptyList())
        fun x(position: Int) = if (plies.total > 0) position.coerceIn(0, plies.total) / plies.total.toDouble() else 0.0
        val last = minOf(plies.graded, plies.evals.size - 1)
        val step = maxOf(1, (last + MAX_POINTS) / MAX_POINTS)
        val positions = (0..last step step).toList().let { if (last >= 0 && last % step != 0) it + last else it }
        return EvalGraph(
            points = positions.map { EvalGraph.Point(x(it), StoredEval(plies.evals[it]).from(viewer).winPercent / 100) },
            ticks = (0 until plies.graded).filter { line.sideAt(it) == viewer }.mapNotNull { ply ->
                gradeAt(ply)?.takeIf { it in TICKS }?.let { EvalGraph.Tick(x(ply + 1), ply, it) }
            },
        )
    }

    companion object {
        /** A longer game skips positions between. */
        const val MAX_POINTS = 240

        private val TICKS =
            setOf(MoveGrade.BRILLIANT, MoveGrade.INACCURACY, MoveGrade.MISTAKE, MoveGrade.MISS, MoveGrade.BLUNDER)
        private val ONLY_WHEN_USED = setOf(MoveGrade.FORCED, MoveGrade.INTERESTING)

        /** The table of the summary. The lists are the server's: the place is [MoveGrade.code]. */
        fun counts(yours: List<Int>, opponents: List<Int>): List<GradeCount> = MoveGrade.entries
            .map { GradeCount(it, yours.getOrElse(it.code) { 0 }, opponents.getOrElse(it.code) { 0 }) }
            .filter { it.grade !in ONLY_WHEN_USED || it.you > 0 || it.opponent > 0 }
    }
}
