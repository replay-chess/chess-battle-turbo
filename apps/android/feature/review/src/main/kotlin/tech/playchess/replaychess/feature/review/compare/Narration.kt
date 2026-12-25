package tech.playchess.replaychess.feature.review.compare

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardBadge
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.board.model.BoardTransition
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.chess.rules.FenException
import tech.playchess.replaychess.core.data.model.ExplanationVisual
import tech.playchess.replaychess.core.data.model.LegendExplanation
import tech.playchess.replaychess.core.data.model.VisualType
import tech.playchess.replaychess.core.designsystem.generated.RcArrowColor
import tech.playchess.replaychess.core.designsystem.generated.RcHighlight
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import java.util.Locale

/** What the engine thinks of the position that is told: centipawns for White, and words. */
internal data class NarrationEval(val score: Double, val words: String)

/** The board that a narrated explanation has reached. */
internal data class NarrationBoard(
    val fen: String,
    val lastMove: UciMove? = null,
    val highlights: Map<Square, RcHighlight> = emptyMap(),
    val arrows: List<BoardArrow> = emptyList(),
    val badges: Map<Square, RcMoveGrade> = emptyMap(),
    val evaluation: NarrationEval? = null,
) {
    fun model(orientation: Side): BoardModel = BoardModel(
        fen = fen,
        orientation = orientation,
        lastMove = lastMove,
        highlights = highlights,
        arrows = arrows,
        badges = badges.mapValues { (_, grade) -> BoardBadge.Grade(grade) },
        transition = BoardTransition.Review,
    )

    companion object {
        /** The segment that is told at a time. */
        fun segmentAt(explanation: LegendExplanation, time: Double): Int =
            explanation.segments.indexOfLast { it.startTime <= time }.coerceAtLeast(0)

        /**
         * All cues of the segments before [segment], then those of this one.
         *
         * @param time null: the whole segment
         * @return null when the position cannot be read
         */
        fun at(explanation: LegendExplanation, segment: Int, time: Double?): NarrationBoard? {
            val stage = try {
                Stage(explanation.fen)
            } catch (_: FenException) {
                return null
            }
            val segments = explanation.segments
            val current = segment.coerceIn(0, maxOf(0, segments.size - 1))
            segments.take(current).forEach { told -> told.visuals.forEach(stage::show) }
            segments.getOrNull(current)?.let { told ->
                val reached = told.visuals.filter { time == null || (it.triggerTime ?: 0.0) <= time }
                // The moves come last, in their order: a mark of this segment belongs to the position after them.
                val (moves, marks) = reached.partition { it.type == VisualType.ShowMove }
                marks.forEach(stage::show)
                moves.forEach(stage::show)
            }
            return stage.board
        }
    }

    private class Stage(private val start: String) {
        private var chess = Chess(start)
        private var shown = NarrationBoard(start)

        val board: NarrationBoard get() = shown.copy(fen = chess.fen)

        fun show(visual: ExplanationVisual) {
            shown = when (visual.type) {
                VisualType.ClearVisuals -> shown.copy(highlights = emptyMap(), arrows = emptyList(), badges = emptyMap(), lastMove = null)
                VisualType.ResetBoard -> {
                    chess = Chess(start)
                    shown.copy(lastMove = null, badges = emptyMap(), evaluation = null)
                }
                VisualType.Highlight -> {
                    val color = RcHighlight.entries.firstOrNull { it.key == visual.color } ?: RcHighlight.Yellow
                    shown.copy(highlights = shown.highlights + visual.squares.mapNotNull(::square).associateWith { color })
                }
                VisualType.Arrow -> {
                    val from = square(visual.from) ?: return
                    val to = square(visual.to) ?: return
                    val color = visual.color?.let(RcArrowColor::named) ?: RcArrowColor.Pv3
                    shown.copy(arrows = shown.arrows + BoardArrow(from, to, BoardArrow.Paint.Line(color)))
                }
                VisualType.ShowMove -> {
                    val san = visual.san ?: return
                    val move = chess.playSan(san) ?: chess.play(san) ?: return
                    shown.copy(lastMove = UciMove(move.from, move.to))
                }
                VisualType.UndoMoves -> {
                    repeat((visual.count ?: 1.0).toInt().coerceAtLeast(1)) { chess.undo() }
                    shown.copy(lastMove = null, badges = emptyMap())
                }
                VisualType.Annotate, VisualType.AnnotateSquare -> {
                    val square = square(visual.square) ?: return
                    shown.copy(badges = shown.badges + (square to (grade(visual.symbol) ?: return)))
                }
                VisualType.ShowEvalBar -> shown.copy(evaluation = NarrationEval(visual.score ?: return, visual.description.orEmpty()))
                VisualType.Unknown -> return
            }
        }

        private fun square(name: String?): Square? = name?.let(Square::parse)

        private fun grade(symbol: String?): RcMoveGrade? = when (symbol) {
            "!!" -> RcMoveGrade.Brilliant
            "!" -> RcMoveGrade.Great
            "!?" -> RcMoveGrade.Interesting
            "?!" -> RcMoveGrade.Inaccuracy
            "?" -> RcMoveGrade.Mistake
            "??" -> RcMoveGrade.Blunder
            else -> symbol?.let(RcMoveGrade::fromKey)
        }
    }
}

/** The recording of a narration. Everything on the main thread. */
internal interface NarrationSound {
    enum class State { Waiting, Playing, Paused, Ended, Failed }

    val state: State

    /** In seconds. */
    val position: Double

    fun play(rate: Float)

    fun pause()

    fun seek(seconds: Double)

    fun close()
}

/** Plays the narration and moves the board with it. Without sound the segments can still be tapped. */
internal class NarrationPlayer(val explanation: LegendExplanation, private val scope: CoroutineScope, private val open: (() -> NarrationSound)?) {
    var isPlaying: Boolean by mutableStateOf(false)
        private set
    var isLoading: Boolean by mutableStateOf(false)
        private set

    /** "Audio unavailable. The text below is the same explanation." */
    var hasFailed: Boolean by mutableStateOf(false)
        private set
    var time: Double by mutableDoubleStateOf(0.0)
        private set
    var segment: Int by mutableIntStateOf(0)
        private set

    /** What the board shows; null while the person walks through the moves. */
    var board: NarrationBoard? by mutableStateOf(null)
        private set
    var rate: Float by mutableFloatStateOf(1f)
        private set

    private var sound: NarrationSound? = null
    private var following: Job? = null

    val hasAudio: Boolean get() = open != null && !hasFailed
    val length: Double = explanation.segments.maxOfOrNull { it.endTime } ?: 0.0
    val progress: Float get() = if (length > 0) (time / length).toFloat() else 0f

    fun toggle() = if (isPlaying) pause() else play()

    private fun play() {
        val sound = sound ?: open?.invoke()?.also { sound = it } ?: return
        if (time >= length) time = 0.0
        sound.seek(time)
        isPlaying = true
        isLoading = true
        sound.play(rate)
        following?.cancel()
        following = scope.launch {
            while (isPlaying) {
                follow(sound)
                delay(STEP_MILLIS)
            }
        }
    }

    private fun follow(sound: NarrationSound) {
        when (sound.state) {
            NarrationSound.State.Failed -> {
                pause()
                hasFailed = true
                close()
                return
            }
            // Something else took the sound: a call, another app.
            NarrationSound.State.Paused -> return pause()
            // The recording may be a little shorter than its text says.
            NarrationSound.State.Ended -> time = length
            NarrationSound.State.Waiting -> isLoading = true
            NarrationSound.State.Playing -> {
                isLoading = false
                time = sound.position.coerceIn(0.0, length)
            }
        }
        segment = NarrationBoard.segmentAt(explanation, time)
        board = NarrationBoard.at(explanation, segment, time)
        if (time >= length) pause()
    }

    fun pause() {
        following?.cancel()
        if (isPlaying) sound?.pause()
        isPlaying = false
        isLoading = false
    }

    /** The person walks through the moves: the board is theirs again. */
    fun leave() {
        pause()
        board = null
    }

    fun open(index: Int) {
        val start = explanation.segments.getOrNull(index)?.startTime ?: return
        segment = index
        time = start
        if (isPlaying) sound?.seek(start)
        // While it plays the board follows the sound, else the whole segment is there at once.
        else board = NarrationBoard.at(explanation, index, null)
    }

    fun nextRate() {
        rate = RATES[(RATES.indexOf(rate) + 1) % RATES.size]
        if (isPlaying) sound?.play(rate)
    }

    fun close() {
        pause()
        sound?.close()
        sound = null
    }

    companion object {
        val RATES = listOf(0.75f, 1f, 1.5f)
        private const val STEP_MILLIS = 100L

        /** "2:05" */
        fun clock(seconds: Double): String = String.format(Locale.US, "%d:%02d", seconds.toInt() / 60, seconds.toInt() % 60)

        /** "0.75×", "1×" */
        fun rateLabel(rate: Float): String = "${if (rate % 1f == 0f) rate.toInt().toString() else rate.toString()}×"
    }
}
