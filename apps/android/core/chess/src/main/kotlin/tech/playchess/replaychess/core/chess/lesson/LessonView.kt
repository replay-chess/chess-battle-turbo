package tech.playchess.replaychess.core.chess.lesson

import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove

/** A ring on a square; [color] is 0xAARRGGBB. */
data class LessonRing(val square: Square, val kind: Kind) {
    enum class Kind(val color: Long) { WRONG(0xFFA3412E), HINT(0xE60369A1) }
}

/** The badge of a solved checkpoint: "best", "brilliant" or "great_find". */
data class LessonBadge(val square: Square, val quality: String)

/** Which of the checkpoints the player is at. */
data class LessonChallenge(val current: Int, val total: Int, val marks: List<Mark>) {
    enum class Mark { DONE, CURRENT, PENDING }

    /** "Challenge 1 / 3". */
    val label: String get() = "Challenge $current / $total"

    /** For the screen reader: "Challenge 1 of 3". */
    val description: String get() = "Challenge $current of $total"
}

/** The big button. */
enum class LessonAction { PLAY, RESUME, PAUSE, GUESS, FINISH }

/** Everything the lesson player shows in one state. */
data class LessonView(
    val fen: String,
    val lastMove: Pair<Square, Square>?,
    /** The side at the bottom of the board. */
    val side: Side,
    /** The side that may move now. */
    val mover: Side?,
    val text: String,
    /** The screen reader reads new text, but not while the moves play by themselves. */
    val isAnnounced: Boolean,
    val badge: LessonBadge?,
    val rings: List<LessonRing>,
    val challenge: LessonChallenge,
    val stars: Int,
    /** "2 of 3 stars so far". */
    val starsLine: String,
    /** "Lesson finished · 2 of 3 stars", only at the end. */
    val doneLine: String?,
    /** "Lesson board. After 16.Qb8+". */
    val boardLabel: String,
    val action: LessonAction,
    val actionLabel: String,
    /** "Show Me Morphy's Move". */
    val showMoveLabel: String,
    val canGoBack: Boolean,
    val canGoOn: Boolean,
    val canHint: Boolean,
    /** From 0 to 1. */
    val progress: Double,
) {
    companion object {
        fun of(run: LessonRun): LessonView {
            val script = run.script
            val step = if (run.ply > script.startPly) script.stepAt(run.ply) else null
            val stars = run.counts.stars
            val legendsMove = "${LessonText.possessive(script.legend)} Move"
            val action = when {
                run.phase == LessonPhase.DONE -> LessonAction.FINISH
                run.isGuessing -> LessonAction.GUESS
                run.isPlaying -> LessonAction.PAUSE
                run.ply <= script.startPly -> LessonAction.PLAY
                else -> LessonAction.RESUME
            }
            return LessonView(
                fen = script.fenAt(run.ply),
                lastMove = step?.squares,
                side = script.side,
                mover = script.side.takeIf { run.isGuessing },
                text = text(run, step),
                isAnnounced = !run.isPlaying || run.phase != LessonPhase.WATCH,
                badge = step?.checkpoint?.takeIf { step.ply in run.results }?.let { checkpoint ->
                    step.squares?.let { LessonBadge(it.second, checkpoint.badge) }
                },
                rings = rings(run),
                challenge = challenge(run),
                stars = stars,
                starsLine = "$stars of ${LessonCounts.MAX_STARS} stars so far",
                doneLine = if (run.phase == LessonPhase.DONE) "Lesson finished · $stars of ${LessonCounts.MAX_STARS} stars" else null,
                boardLabel = "Lesson board. ${step?.let { "After ${LessonText.move(it)}" } ?: "Start position"}",
                action = action,
                actionLabel = when (action) {
                    LessonAction.PLAY -> "Play Lesson"
                    LessonAction.RESUME -> "Resume"
                    LessonAction.PAUSE -> "Pause"
                    LessonAction.GUESS -> "Play $legendsMove on the Board"
                    LessonAction.FINISH -> "Finish Lesson"
                },
                showMoveLabel = "Show Me $legendsMove",
                canGoBack = run.ply > script.startPly,
                canGoOn = run.phase == LessonPhase.WATCH || run.phase == LessonPhase.ANSWERED,
                canHint = run.isGuessing && !run.isHintShown,
                progress = ((run.ply - script.startPly) / (script.endPly - script.startPly).coerceAtLeast(1).toDouble()).coerceIn(0.0, 1.0),
            )
        }

        private val LessonScript.Step.squares: Pair<Square, Square>?
            get() = UciMove.parse(uci.lowercase())?.let { it.from to it.to }

        private fun text(run: LessonRun, step: LessonScript.Step?): String {
            val script = run.script
            val question = script.stepAt(run.ply + 1)?.checkpoint
            val checkpoint = step?.checkpoint
            return when {
                run.phase == LessonPhase.DONE -> script.outro
                run.phase == LessonPhase.WRONG && run.wrong != null ->
                    "Not ${LessonText.possessive(script.legend)} move: ${run.wrong.san}. ${question?.hint.orEmpty()}".trimEnd()

                run.phase == LessonPhase.GUESS -> question?.prompt.orEmpty()
                run.phase == LessonPhase.ANSWERED && run.answer != null && checkpoint != null -> {
                    val correct = checkpoint.correctText.ifEmpty { step.narration.orEmpty() }
                    when (run.answer) {
                        AnswerKind.SHOWN -> step.narration ?: checkpoint.correctText
                        AnswerKind.ALSO_STRONG -> "Also strong. ${script.legend} played ${step.san}. $correct".trimEnd()
                        AnswerKind.MOVE -> correct
                    }
                }

                run.ply <= script.startPly -> script.intro
                else -> step?.narration.orEmpty()
            }
        }

        private fun rings(run: LessonRun): List<LessonRing> {
            val wrong = run.wrong.takeIf { run.phase == LessonPhase.WRONG }
            val hinted = run.script.stepAt(run.ply + 1)?.squares?.first.takeIf { run.isGuessing && run.isHintShown }
            return listOfNotNull(wrong?.from, wrong?.to).map { LessonRing(it, LessonRing.Kind.WRONG) } +
                listOfNotNull(hinted).map { LessonRing(it, LessonRing.Kind.HINT) }
        }

        /** The next open checkpoint, but the one just answered while its answer is on the screen. */
        private fun challenge(run: LessonRun): LessonChallenge {
            val plies = run.script.checkpointPlies
            val done = plies.count { it <= run.ply }
            val current = when (run.phase) {
                LessonPhase.DONE -> plies.size
                LessonPhase.ANSWERED -> done
                else -> done + 1
            }
            val marks = plies.map {
                when {
                    it <= run.ply -> LessonChallenge.Mark.DONE
                    run.isGuessing && it == run.ply + 1 -> LessonChallenge.Mark.CURRENT
                    else -> LessonChallenge.Mark.PENDING
                }
            }
            return LessonChallenge(minOf(maxOf(current, 1), plies.size), plies.size, marks)
        }
    }
}
