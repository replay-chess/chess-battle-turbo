package tech.playchess.replaychess.feature.learn.lesson

import tech.playchess.replaychess.core.board.model.BoardBadge
import tech.playchess.replaychess.core.chess.game.MoveText
import tech.playchess.replaychess.core.chess.lesson.CheckpointOutcome
import tech.playchess.replaychess.core.chess.lesson.LessonChallenge
import tech.playchess.replaychess.core.chess.lesson.LessonCounts
import tech.playchess.replaychess.core.chess.lesson.LessonResume
import tech.playchess.replaychess.core.chess.lesson.LessonRun
import tech.playchess.replaychess.core.chess.lesson.LessonScript
import tech.playchess.replaychess.core.chess.lesson.LessonSignal
import tech.playchess.replaychess.core.chess.lesson.LessonText
import tech.playchess.replaychess.core.chess.lesson.LessonView
import tech.playchess.replaychess.core.data.model.CheckpointResult
import tech.playchess.replaychess.core.data.model.Lesson
import tech.playchess.replaychess.core.data.model.LessonEvent
import tech.playchess.replaychess.core.data.model.LessonProgress
import tech.playchess.replaychess.core.data.model.LessonSaved
import tech.playchess.replaychess.core.data.model.LessonStatus
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.curly

/** Between the server's lesson and the player. */
internal fun Lesson.script(): LessonScript = LessonScript(
    legend = legend.short,
    side = legendColor,
    startPly = startPly,
    endPly = endPly,
    startFen = startFen,
    steps = steps.map { step ->
        LessonScript.Step(
            step.ply,
            step.san,
            step.uci,
            step.fen,
            step.narration,
            step.checkpoint?.let { LessonScript.Checkpoint(it.prompt, it.hint, it.correctText, it.badge, it.alsoAccept) },
        )
    },
    intro = intro,
    outro = outro,
    contentVersion = contentVersion,
)

/** Where a member stopped. While a run waits on the phone, the phone knows more than the server. */
internal fun resumeOf(script: LessonScript, progress: LessonProgress?, memory: LessonMemory?, isWaiting: Boolean): LessonResume? {
    if (isWaiting && memory != null) {
        return LessonResume.of(
            isInProgress = !memory.isCompleted,
            isCompleted = memory.isCompleted,
            lastPly = memory.lastPly,
            contentVersion = memory.contentVersion,
            results = memory.results.mapNotNull { (ply, wire) -> CheckpointOutcome.ofWire(wire)?.let { ply to it } }.toMap(),
            script = script,
        )
    }
    if (progress == null) return null
    return LessonResume.of(
        isInProgress = progress.status == LessonStatus.InProgress,
        isCompleted = progress.status == LessonStatus.Completed,
        lastPly = progress.lastPly,
        contentVersion = progress.contentVersion,
        results = progress.checkpoints.entries.mapNotNull { (ply, result) -> ply.toIntOrNull()?.let { it to result.outcome } }.toMap(),
        script = script,
    )
}

private val CheckpointResult.outcome: CheckpointOutcome
    get() = when (this) {
        CheckpointResult.FirstTry -> CheckpointOutcome.FIRST_TRY
        CheckpointResult.AfterWrong -> CheckpointOutcome.AFTER_WRONG
        CheckpointResult.Hint -> CheckpointOutcome.HINT
        CheckpointResult.Shown -> CheckpointOutcome.SHOWN
    }

private val CheckpointOutcome.result: CheckpointResult
    get() = when (this) {
        CheckpointOutcome.FIRST_TRY -> CheckpointResult.FirstTry
        CheckpointOutcome.AFTER_WRONG -> CheckpointResult.AfterWrong
        CheckpointOutcome.HINT -> CheckpointResult.Hint
        CheckpointOutcome.SHOWN -> CheckpointResult.Shown
    }

internal fun LessonSignal.event(): LessonEvent = when (this) {
    is LessonSignal.Start -> LessonEvent.Start(seq, isResume, contentVersion)
    is LessonSignal.Checkpoint -> LessonEvent.Checkpoint(seq, ply, outcome.result)
    is LessonSignal.Position -> LessonEvent.Position(seq, ply)
    is LessonSignal.Complete -> LessonEvent.Complete(seq, counts.hints, counts.shown, counts.firstTry, durationMillis)
}

/** "best", "brilliant" or "great_find". */
internal fun lessonBadge(quality: String): BoardBadge = BoardBadge.Grade(
    when (quality) {
        "brilliant" -> RcMoveGrade.Brilliant
        "great_find" -> RcMoveGrade.Great
        else -> RcMoveGrade.Best
    },
)

/** The words around the player (docs/native/analysis/09 sections 5.7 and 5.8). */
internal object LessonWords {
    /** "The Opera Game" gives "Opera Game". */
    fun short(title: String): String = title.removePrefix("The ")

    /** "Opera Game · 1 / 3" */
    fun bar(lesson: Lesson, challenge: LessonChallenge): String =
        if (challenge.total == 0) short(lesson.title) else "${short(lesson.title)} · ${challenge.current} / ${challenge.total}"

    /** "Morphy · Paris 1858" */
    fun game(lesson: Lesson): String {
        val year = lesson.year.takeIf { it > 0 }?.toString().orEmpty()
        val event = lesson.event.trim()
        return LearnText.line(lesson.legend.short, if (year in event) event else "$event $year".trim())
    }

    /**
     * What the coach says. A step back to a question that is answered has no narration of its own in most lessons (the web
     * shows nothing there): the words of the answer say what the move did.
     */
    fun coach(run: LessonRun, view: LessonView): String =
        view.text.ifEmpty { run.script.stepAt(run.ply)?.checkpoint?.correctText.orEmpty() }.curly()

    /** "17.Rd8# · 1–0": under the last board. */
    fun ending(lesson: Lesson): String {
        val last = lesson.steps.lastOrNull() ?: return ""
        val move = MoveText.numbered(last.ply, last.san)
        return if (last.san.endsWith('#')) "$move · ${if (last.ply % 2 == 1) "1–0" else "0–1"}" else move
    }

    fun finalBoard(lesson: Lesson): String {
        val last = lesson.steps.lastOrNull() ?: return "Final position"
        return if (last.san.endsWith('#')) "Final position: ${last.san.dropLast(1)} is checkmate." else "Final position, after ${last.san}."
    }
}

/** A finished run: what the last page of the lesson says. */
internal data class LessonFinish(
    val lesson: Lesson,
    val results: Map<Int, CheckpointOutcome>,
    /** The best result before this run. */
    val bestBefore: Int = 0,
    /** Null while the run is on this phone only. */
    val saved: LessonSaved? = null,
    /** The server does not take this run: another device has a newer one, or the lesson was changed. */
    val isRefused: Boolean = false,
) {
    val stars: Int = LessonCounts.of(results.values).stars

    /** Every star is there; nothing to win with a replay. */
    val isPerfect: Boolean get() = stars >= LessonCounts.MAX_STARS

    /** It goes to the server later. */
    val isWaiting: Boolean get() = saved == null && !isRefused

    val sentence: String get() = LessonText.summary(results, lesson.script()).curly()

    /** "Best: 3 stars", only when this run was not the best one. */
    val bestLine: String?
        get() = maxOf(bestBefore, saved?.bestStars ?: 0).takeIf { it > stars }?.let { "Best: ${LearnText.count(it, "star")}" }

    /** "Legend lesson · Morphy · 2 of 5" */
    val eyebrow: String
        get() = LearnText.line(
            "Legend lesson",
            lesson.legend.short,
            lesson.legendIndex.takeIf { it.total > 1 }?.let { "${it.order} of ${it.total}" },
        )

    val milestone: String? get() = saved?.milestone?.let { "Milestone · first legend lesson finished" }

    /** Said only when the server has answered. */
    val isLastOfLegend: Boolean get() = saved != null && saved.next == null
}
