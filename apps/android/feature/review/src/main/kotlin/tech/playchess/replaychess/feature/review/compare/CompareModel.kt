package tech.playchess.replaychess.feature.review.compare

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.review.ReviewLine
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ReviewApi
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.ComparisonStatus
import tech.playchess.replaychess.core.data.model.DivergedBy
import tech.playchess.replaychess.core.data.model.Divergence
import tech.playchess.replaychess.core.data.model.LegendComparison
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.CompareTab
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.PracticeStart
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Haptics
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.generated.RcLightColors
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.feature.review.GameNews
import tech.playchess.replaychess.feature.review.shared.boardAfter
import tech.playchess.replaychess.feature.review.shared.has
import tech.playchess.replaychess.feature.review.shared.isMember
import tech.playchess.replaychess.feature.review.shared.reviewLine

/** Opens the recording at an address. */
internal fun interface NarrationSounds {
    fun open(url: String): NarrationSound
}

/** RV8: the member's game beside the legend's, from the same position. */
@HiltViewModel(assistedFactory = CompareModel.Factory::class)
internal class CompareModel @AssistedInject constructor(
    @Assisted private val route: AppRoute.LegendCompare,
    private val api: ApiClient,
    private val session: SessionStore,
    private val haptics: Haptics,
    private val sounds: NarrationSounds,
    news: GameNews,
) : ViewModel() {
    sealed interface Phase {
        data object Loading : Phase

        data object Ready : Phase

        /** Not the person's game, or it did not start from a legend's position. */
        data object Missing : Phase

        data class Locked(val reason: PaywallReason) : Phase

        data class Failed(val error: ApiError) : Phase
    }

    /** Whose moves the stepper walks through. */
    enum class LineSide { Yours, Legend }

    var phase: Phase by mutableStateOf(Phase.Loading)
        private set
    var compare: LegendComparison? by mutableStateOf(null)
        private set
    var side: LineSide by mutableStateOf(if (route.tab == CompareTab.LegendMoves) LineSide.Legend else LineSide.Yours)
        private set

    /** Moves played on that line, 0 is the start. */
    var position: Int by mutableIntStateOf(0)
        private set
    var tab: CompareTab by mutableStateOf(route.tab ?: CompareTab.Explanation)
        private set
    var narration: NarrationPlayer? by mutableStateOf(null)
        private set

    private var yours: ReviewLine? by mutableStateOf(null)
    private var legend: ReviewLine? by mutableStateOf(null)
    private var hasAskedForChances = false
    private var loading: Job? = null

    val ref: String get() = route.ref

    init {
        load()
        viewModelScope.launch {
            news.events.collect { event ->
                val game = when (event) {
                    is UserEvent.CompareReady -> event.gameRef
                    is UserEvent.AnalysisDone -> event.gameRef
                    else -> null
                }
                if (game == ref) load()
            }
        }
        viewModelScope.launch { news.resync.collect { load() } }
    }

    fun load(): Job {
        loading?.cancel()
        return viewModelScope.launch {
            val request = ReviewApi.legend(ref, withExplanation = true).copy(keep = true)
            if (compare == null) api.cached(request)?.let { take(it.data) }
            try {
                val fresh = api.send(request).data
                take(fresh)
                computeIfNeeded(fresh)
            } catch (e: ApiException) {
                failed(e.error)
            }
        }.also { loading = it }
    }

    fun tryAgain() {
        phase = Phase.Loading
        load()
    }

    private fun failed(error: ApiError) {
        // What is on the screen stays there.
        if (compare != null) return
        val locked = error.paywallReason
        phase = when {
            locked != null -> Phase.Locked(locked)
            error.code == ApiErrorCode.NOT_FOUND || error.code == ApiErrorCode.FORBIDDEN -> Phase.Missing
            else -> Phase.Failed(error)
        }
    }

    private fun take(fresh: LegendComparison) {
        val isFirst = compare == null
        val mine = reviewLine(fresh.startFen, fresh.startPly, fresh.yourLine.uci)
        val theirs = reviewLine(fresh.startFen, fresh.startPly, fresh.legendLine.uci)
        if (mine == null || theirs == null) {
            phase = Phase.Missing
            return
        }
        yours = mine
        legend = theirs
        compare = fresh
        if (isFirst) position = (route.ply ?: split?.ply ?: last).coerceIn(0, last)
        val explanation = fresh.explanation
        if (narration == null && explanation != null && explanation.segments.isNotEmpty()) {
            narration = NarrationPlayer(explanation, viewModelScope, fresh.audioUrl?.let { url -> { sounds.open(url) } })
        }
        phase = Phase.Ready
    }

    /** The chances after the split are searched once, when somebody looks at them. */
    private suspend fun computeIfNeeded(fresh: LegendComparison) {
        val isMissing = fresh.status == ComparisonStatus.FactsReady && fresh.analysisStatus == AnalysisStatus.Done &&
            fresh.evalAtDivergence == null && fresh.divergence?.by == DivergedBy.User && fresh.attempts < MOST_ATTEMPTS
        if (hasAskedForChances || !isMissing || !session.state.value.isMember) return
        hasAskedForChances = true
        try {
            api.send(ReviewApi.computeLegend(ref))
        } catch (_: ApiException) {
            // The rest of the page does not need them.
        }
    }

    // The board

    private val line: ReviewLine? get() = if (side == LineSide.Yours) yours else legend
    val split: Divergence? get() = compare?.divergence
    val last: Int get() = line?.size ?: 0
    val isAtSplit: Boolean get() = position == split?.ply

    /** The narration moves the board. */
    val isNarrated: Boolean get() = narration?.board != null

    fun open(next: CompareTab) {
        if (next == tab) return
        tab = next
        if (next == CompareTab.YourMoves) side = LineSide.Yours
        if (next == CompareTab.LegendMoves) side = LineSide.Legend
        if (next == CompareTab.Explanation) narration?.pause() else narration?.leave()
        position = minOf(position, last)
    }

    /** A step of the person ends the narration. */
    fun show(next: Int, on: LineSide = side) {
        narration?.leave()
        side = on
        val place = next.coerceIn(0, last)
        if (place != position) haptics.perform(HapticCue.Select)
        position = place
    }

    val board: BoardModel?
        get() {
            val you = compare?.you ?: return null
            narration?.board?.let { return it.model(you) }
            val shown = line?.boardAfter(position - 1, you) ?: return null
            val split = split?.takeIf { isAtSplit } ?: return shown
            val arrows = listOf(split.userUci to YourArrow, split.legendUci to LegendArrow).mapNotNull { (uci, color) ->
                UciMove.parse(uci)?.let { BoardArrow(it, BoardArrow.Paint.Custom(color)) }
            }
            return shown.copy(arrows = arrows)
        }

    val boardLabel: String
        get() {
            val name = compare?.legend?.name ?: return "Board"
            val line = line ?: return "Board"
            val place = if (position == 0) "Starting position" else "Position after ${line.textAt(position - 1)}"
            val split = split?.takeIf { isAtSplit } ?: return "$place in ${if (side == LineSide.Yours) "your line" else "$name’s line"}."
            val who = if (split.by == DivergedBy.User) "you played" else "the game went"
            return "$place. ${line.sideAt(position).label} to move: $who ${split.moveLabel}${split.userSan}, " +
                "$name played ${split.moveLabel}${split.legendSan}. The grey arrow is the game’s move, the blue arrow $name’s."
        }

    /** "Move 12.Ba4" */
    val positionLabel: String get() = if (position == 0) "Start" else line?.let { "Move ${it.textAt(position - 1)}" }.orEmpty()

    // Where the buttons lead

    /** Practice goes on from the position on the board, when that is one of the member's game. */
    val practice: AppRoute.Practice
        get() {
            val suggested = compare?.practice?.ply ?: 0
            val ply = if (side == LineSide.Yours && !isNarrated) minOf(position, maxOf(0, (yours?.size ?: 0) - 1)) else suggested
            return AppRoute.Practice(PracticeStart.Game(ref, ply), SOURCE)
        }

    /** Null: the coach answers only about a game that was analysed. */
    val coach: AppRoute.ReviewCoach?
        get() {
            val compare = compare?.takeIf { it.analysisStatus == AnalysisStatus.Done } ?: return null
            val state = session.state.value
            if (!state.has("coach") || !state.isMember) return null
            return AppRoute.ReviewCoach(ref, compare.divergence?.ply ?: compare.practice.ply, source = SOURCE)
        }

    val canShare: Boolean
        get() = compare?.analysisStatus == AnalysisStatus.Done && session.state.value.let { it.has("review-share") && it.isMember }
    val hasMorePositions: Boolean get() = session.state.value.has("learn-v3")

    override fun onCleared() {
        narration?.close()
    }

    @AssistedFactory
    interface Factory {
        fun create(route: AppRoute.LegendCompare): CompareModel
    }

    companion object {
        /** Tells a practice game where it came from. */
        const val SOURCE = "compare"
        private const val MOST_ATTEMPTS = 3
        val YourArrow = Color(0xD95A5A5A)

        /** The same blue in light and dark: the board looks the same in both. */
        val LegendArrow = RcLightColors.sky500
    }
}
