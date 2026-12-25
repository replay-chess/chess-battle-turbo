package tech.playchess.replaychess.feature.review.game

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import tech.playchess.replaychess.core.chess.review.AnalysisProgress
import tech.playchess.replaychess.core.chess.review.DeltaFit
import tech.playchess.replaychess.core.chess.review.GameGrades
import tech.playchess.replaychess.core.chess.review.GradeDelta
import tech.playchess.replaychess.core.chess.review.GradedPlies
import tech.playchess.replaychess.core.chess.review.MomentOutcome
import tech.playchess.replaychess.core.chess.review.MomentRun
import tech.playchess.replaychess.core.chess.review.MoveGrade
import tech.playchess.replaychess.core.chess.review.ReviewLine
import tech.playchess.replaychess.core.chess.review.StoredEval
import tech.playchess.replaychess.core.chess.review.WritingStep
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ReviewApi
import tech.playchess.replaychess.core.data.model.AnalyseReason
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.KeyMoment
import tech.playchess.replaychess.core.data.model.Review
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.feature.review.Cpu
import tech.playchess.replaychess.feature.review.GameNews
import tech.playchess.replaychess.feature.review.share.SharedPlace
import tech.playchess.replaychess.feature.review.shared.graded
import tech.playchess.replaychess.feature.review.shared.has
import tech.playchess.replaychess.feature.review.shared.isMember
import tech.playchess.replaychess.feature.review.shared.lockedReason
import tech.playchess.replaychess.feature.review.shared.moment
import tech.playchess.replaychess.feature.review.shared.result
import tech.playchess.replaychess.feature.review.shared.reviewLine
import tech.playchess.replaychess.feature.review.shared.turnAfter

/** Where the analysis of a game stands. */
internal sealed interface Stage {
    /** Nobody asked for it, and this person cannot. */
    data object NotReviewed : Stage

    data class Queued(val etaSec: Int?) : Stage

    data object Running : Stage

    /** All moves are graded; the coach looks for the moments. */
    data class Writing(val step: WritingStep?) : Stage

    /** [failedAtPly] null: the analysis did not start. [retryAt]: when the server tries again by itself. */
    data class Failed(val retryable: Boolean, val retryAt: Long? = null, val failedAtPly: Int? = null) : Stage

    data object Skipped : Stage

    data object Done : Stage

    val isWorking: Boolean get() = this is Queued || this == Running || this is Writing
}

/** "19.Qd2", its grade and why. */
internal data class MoveLine(val move: String, val grade: MoveGrade?, val label: String, val reason: String?)

/** One review: the game, the grades as they arrive, the move on the board, and the walk through the key moments. */
@HiltViewModel(assistedFactory = ReviewModel.Factory::class)
internal class ReviewModel @AssistedInject constructor(
    @Assisted val route: AppRoute.Review,
    private val api: ApiClient,
    private val session: SessionStore,
    private val realtime: Realtime,
    private val services: WalkServices,
    @param:Cpu private val cpu: CoroutineDispatcher,
    news: GameNews,
) : ViewModel() {
    sealed interface Phase {
        data object Loading : Phase

        data object Ready : Phase

        /** Not the person's game, or no game at all. */
        data object Missing : Phase

        data class Locked(val reason: PaywallReason) : Phase

        data class Failed(val error: ApiError) : Phase
    }

    var phase: Phase by mutableStateOf(Phase.Loading)
        private set
    var review: Review? by mutableStateOf(null)
        private set
    var line: ReviewLine? by mutableStateOf(null)
        private set
    var grades: GameGrades? by mutableStateOf(null)
        private set

    /** The last move on the board; -1 is the start. */
    var ply: Int by mutableIntStateOf(-1)
        private set
    var stage: Stage? by mutableStateOf(null)
        private set
    var isStale: Boolean by mutableStateOf(false)
        private set
    var isRetrying: Boolean by mutableStateOf(false)
        private set
    var isFlipped: Boolean by mutableStateOf(false)
        private set

    /** Open while the person looks for the better moves. */
    var walk: MomentWalk? by mutableStateOf(null)
        private set

    /** Shown once by the screen. */
    var toast: RcToast? by mutableStateOf(null)

    /** Something about this game was heard since the last look. */
    private var isHeard = false
    private var nextGapRead = 0
    private var hasRequested = false
    private var opensMoment = route.moment
    private var loading: Job? = null

    val ref: String get() = route.ref
    val isMember: Boolean get() = session.state.value.isMember
    val lockedReason: PaywallReason get() = session.state.value.lockedReason ?: PaywallReason.Expired

    /** Those this version can show. */
    val moments: List<KeyMoment> get() = review?.review?.moments.orEmpty().filter { it.moment() != null }

    val orientation: Side
        get() {
            val side = review?.you ?: Side.WHITE
            return if (isFlipped) side.opposite else side
        }

    fun has(flag: String): Boolean = session.state.value.has(flag)

    val progress: AnalysisProgress
        get() {
            val graded = grades?.plies?.graded ?: 0
            val total = grades?.plies?.total?.takeIf { it > 0 } ?: line?.size ?: 0
            return (stage as? Stage.Writing)?.let { AnalysisProgress.writing(graded, total, it.step) } ?: AnalysisProgress.of(graded, total)
        }

    init {
        viewModelScope.launch {
            api.cached(request)?.let { take(it.data) }
            load().join()
        }
        viewModelScope.launch { news.events.collect(::take) }
        viewModelScope.launch { news.resync.collect { if (stage != Stage.Done) load() } }
    }

    private val request get() = ReviewApi.review(ref).copy(keep = true)

    // Loading

    fun load(): Job {
        loading?.cancel()
        return viewModelScope.launch {
            try {
                val fresh = api.send(request).data
                isStale = false
                take(fresh)
                requestIfNeeded()
            } catch (e: ApiException) {
                failed(e.error)
            }
        }.also { loading = it }
    }

    fun tryAgain() {
        if (review == null) phase = Phase.Loading
        load()
    }

    private fun failed(error: ApiError) {
        val reason = error.paywallReason
        when {
            review != null -> isStale = true
            reason != null -> phase = Phase.Locked(reason)
            error.code == ApiErrorCode.NOT_FOUND || error.code == ApiErrorCode.FORBIDDEN -> phase = Phase.Missing
            else -> phase = Phase.Failed(error)
        }
    }

    private suspend fun take(fresh: Review) {
        val isFirst = review == null
        val known = line
        val next = if (known != null && review?.moves == fresh.moves) known else withContext(cpu) { reviewLine(fresh.game.startFen, fresh.game.startPly, fresh.moves) }
        review = fresh
        line = next
        if (next == null) {
            phase = Phase.Failed(ApiError(ApiErrorCode.CONTRACT_MISMATCH))
            return
        }
        grades = fresh.analysis?.let { GameGrades(next, it.graded()) }
        stage = stageOf(fresh)
        nextGapRead = 0
        phase = Phase.Ready
        if (isFirst) ply = next.nearestPly(route.ply ?: (next.size - 1))
        val open = opensMoment
        if (fresh.status == AnalysisStatus.Done && open != null) {
            opensMoment = null
            openMoment(open)
        }
    }

    private fun stageOf(review: Review): Stage = when (review.status) {
        AnalysisStatus.Done -> Stage.Done
        AnalysisStatus.Skipped -> Stage.Skipped
        AnalysisStatus.Failed -> review.analysis?.failure.let { Stage.Failed(it?.retryable ?: true, it?.retryAt.isoMillis(), it?.failedAtPly) }
        // What the coach does now is only in the events.
        AnalysisStatus.Running -> stage as? Stage.Writing ?: Stage.Running
        AnalysisStatus.Queued -> Stage.Queued(review.analysis?.queue?.etaSec)
        AnalysisStatus.None, AnalysisStatus.Unknown -> if (isMember) Stage.Queued(null) else Stage.NotReviewed
    }

    /** Opening a game without a review asks for its analysis. */
    private suspend fun requestIfNeeded() {
        val review = review ?: return
        val isOld = review.status == AnalysisStatus.Done && (review.analysis?.version ?: CURRENT_GRADING) < CURRENT_GRADING
        if (!isMember || hasRequested || (review.status != AnalysisStatus.None && !isOld)) return
        hasRequested = true
        try {
            val queued = api.send(ReviewApi.analyse(ref, if (isOld) AnalyseReason.Regrade else AnalyseReason.Opened)).data
            if (!isOld && (stage as? Stage.Queued)?.etaSec == null) {
                stage = if (queued.status == AnalysisStatus.Running) Stage.Running else Stage.Queued(queued.etaSec)
            }
        } catch (e: ApiException) {
            if (isOld) return
            when (e.error.code) {
                ApiErrorCode.CONFLICT -> stage = Stage.Skipped
                ApiErrorCode.GONE -> stage = failedForGood
                else -> {
                    // "Retry Analysis" is there, and nothing pretends to work.
                    stage = Stage.Failed(retryable = true)
                    hasRequested = false
                    toast = RcToast(ReviewCopy.CANNOT_START, RcToastKind.Error, "Retry", ::retry)
                }
            }
        }
    }

    private val failedForGood get() = Stage.Failed(retryable = false, failedAtPly = grades?.plies?.graded)

    fun retry() {
        val before = stage
        val review = review ?: return
        if (!isMember || isRetrying) return
        isRetrying = true
        stage = Stage.Queued(null)
        viewModelScope.launch {
            try {
                val eta = if (review.analysis == null) api.send(ReviewApi.analyse(ref)).data.etaSec else api.send(ReviewApi.retry(ref)).data.etaSec
                if (stage is Stage.Queued) stage = Stage.Queued(eta)
            } catch (e: ApiException) {
                when (e.error.code) {
                    // It runs already.
                    ApiErrorCode.CONFLICT -> Unit
                    ApiErrorCode.GONE -> stage = failedForGood
                    else -> {
                        stage = before
                        toast = RcToast(ReviewCopy.RETRY_FAILED, RcToastKind.Error)
                    }
                }
            }
            isRetrying = false
        }
    }

    // While the analysis runs

    private fun take(event: UserEvent) {
        val now = stage
        when (event) {
            is UserEvent.AnalysisQueued -> if (event.gameRef == ref) {
                isHeard = true
                if (now != Stage.Done && now != Stage.Running && now !is Stage.Writing) stage = Stage.Queued(event.etaSec)
            }
            is UserEvent.AnalysisProgress -> if (event.gameRef == ref) {
                isHeard = true
                merge(event)
            }
            is UserEvent.AnalysisWriting -> if (event.gameRef == ref) {
                isHeard = true
                val at = event.at
                val of = event.of
                if (now != Stage.Done && review != null) stage = Stage.Writing(if (at != null && of != null) WritingStep(at, of) else null)
            }
            is UserEvent.AnalysisFailed -> if (event.gameRef == ref) {
                isHeard = true
                if (now != Stage.Done && review != null) {
                    stage = Stage.Failed(event.retryable, event.retryAt.isoMillis(), event.failedAtPly)
                    load()
                }
            }
            is UserEvent.AnalysisDone -> if (event.gameRef == ref) load()
            is UserEvent.ReviewTextReady -> if (event.gameRef == ref) load()
            else -> Unit
        }
    }

    private fun merge(event: UserEvent.AnalysisProgress) {
        val line = line ?: return
        if (stage == Stage.Done || stage == Stage.Skipped) return
        val known = grades?.plies ?: GradedPlies(0, event.totalPlies, emptyList(), "", "")
        val delta = GradeDelta(event.from, event.gradedPlies, event.totalPlies, event.evals, event.best, event.j)
        when (delta.fit(known)) {
            DeltaFit.APPLY -> {
                grades = GameGrades(line, known.with(delta))
                stage = Stage.Running
            }
            DeltaFit.GAP -> {
                // Moves are missing: read the review again, but not with every message.
                stage = Stage.Running
                if (event.gradedPlies >= nextGapRead) {
                    nextGapRead = checkpoint(event.gradedPlies, event.totalPlies)
                    load()
                }
            }
            DeltaFit.STALE, DeltaFit.CLOSED -> Unit
        }
    }

    /**
     * Runs while the analysis works and the screen is open: asks the server when the events do not come, without the socket after
     * [OFFLINE_CHECKS] seconds, and with it after [SILENCE] quiet ones.
     */
    suspend fun poll() {
        var offline = 0
        var quiet = 0
        while (stage?.isWorking == true) {
            delay(1_000)
            if (realtime.status.value == RealtimeStatus.Live) {
                offline = 0
                quiet = if (isHeard) 0 else quiet + 1
                isHeard = false
                if (quiet >= SILENCE) {
                    quiet = 0
                    check()
                }
            } else {
                quiet = 0
                offline++
                if (offline in OFFLINE_CHECKS) check()
            }
        }
    }

    private suspend fun check() {
        val now = try {
            api.send(ReviewApi.status(ref)).data.analysis
        } catch (_: ApiException) {
            return
        }
        val hasMore = now.gradedPlies > (grades?.plies?.graded ?: 0)
        when {
            now.status == AnalysisStatus.Queued && !hasMore -> stage = Stage.Queued(now.etaSec)
            now.status == AnalysisStatus.Running && !hasMore -> if (stage !is Stage.Writing) stage = Stage.Running
            now.status != AnalysisStatus.None -> load().join()
        }
    }

    /** The screen is in front again: what happened meanwhile? */
    fun shown() {
        if (phase == Phase.Ready && (stage != Stage.Done || isStale)) load()
    }

    // The board

    fun flip() {
        isFlipped = !isFlipped
    }

    fun show(next: Int) {
        ply = line?.nearestPly(next) ?: return
    }

    fun step(by: Int) {
        val before = ply
        show(ply + by)
        if (ply != before) services.haptics.perform(HapticCue.Select)
    }

    val evaluation: StoredEval?
        get() = grades?.evalAt(walk?.run?.board?.evalPosition ?: (ply + 1))?.takeIf(StoredEval::isValid)

    /** Null at the start position. */
    val moveLine: MoveLine?
        get() {
            val line = line ?: return null
            if (ply !in line.moves.indices) return null
            val grade = grades?.gradeAt(ply)
            if (grade != null) return MoveLine(line.textAt(ply), grade, "${grade.label}.", grades?.reasonAt(ply))
            val (label, reason) = ReviewCopy.ungraded(stage)
            return MoveLine(line.textAt(ply), null, label, reason)
        }

    // The key moments

    /** "Start Review": the first moment, or where the last visit stopped. */
    fun startReview() {
        val progress = review?.review?.progress ?: return
        openMoment(MomentRun.resumeIndex(progress.momentIndex, progress.completedAt != null, moments.size))
    }

    private fun openMoment(index: Int) {
        val review = review ?: return
        val line = line ?: return
        if (moments.isEmpty()) return
        walk = MomentWalk(review, line, index, services, viewModelScope, ::settle)
    }

    /** Back to the summary, at the move of the moment. */
    fun leaveMoments() {
        val open = walk ?: return
        ply = open.moment.ply
        open.flushSoon()
        walk = null
    }

    /** Back to the moment before; from the first one to the summary. */
    fun previousMoment() {
        val open = walk ?: return
        if (open.index > 0) open.go(open.index - 1) else leaveMoments()
    }

    /** The first answer of a moment is part of the review from now on. */
    private fun settle(ply: Int, outcome: MomentOutcome, attempts: Int) {
        val review = review ?: return
        val content = review.review ?: return
        val moments = content.moments.map { if (it.ply == ply && it.result == null) it.copy(result = outcome.result, attempts = attempts) else it }
        this.review = review.copy(review = content.copy(moments = moments))
    }

    // Ways out

    /** The position whose link the person makes. */
    var sharing: SharedPlace? by mutableStateOf(null)

    fun sharePosition() {
        val line = line ?: return
        val at = "Move ${line.numberAt(ply.coerceAtLeast(0))} · ${line.turnAfter(ply)}"
        sharing = SharedPlace(ref, ply, line.fenAt(ply + 1), orientation, at)
    }

    /** The coach is for members, after the analysis. */
    val canAskCoach: Boolean get() = has("coach") && isMember && stage == Stage.Done

    /** The coach's board shows the position before a ply. A move with an error is explained. */
    val coachRoute: AppRoute.ReviewCoach
        get() {
            walk?.let { return AppRoute.ReviewCoach(ref, ply = it.moment.ply, explain = true, source = "moment") }
            val isError = grades?.gradeAt(ply) in ERRORS
            return AppRoute.ReviewCoach(ref, ply = if (isError) ply else (ply + 1).coerceAtLeast(0), explain = isError, source = "summary")
        }

    /** @throws ApiException */
    suspend fun pgn(): String = api.send(ReviewApi.pgn(ref)).data

    override fun onCleared() {
        walk?.flushSoon()
    }

    @AssistedFactory
    interface Factory {
        fun create(route: AppRoute.Review): ReviewModel
    }

    companion object {
        /** `analysis.version`: an older review is graded again. */
        private const val CURRENT_GRADING = 1
        private val ERRORS = setOf(MoveGrade.INACCURACY, MoveGrade.MISTAKE, MoveGrade.MISS, MoveGrade.BLUNDER)

        /** Seconds without the socket at which the server is asked instead. */
        val OFFLINE_CHECKS: Set<Int> = setOf(5, 9, 17) + (32..183 step 15)

        /** Quiet seconds with the socket. */
        const val SILENCE = 45

        /** Where the server saves a running analysis: every 10 to 40 plies. */
        fun checkpoint(graded: Int, total: Int): Int {
            val spacing = ((total + 6) / 7).coerceIn(10, 40)
            return (graded / spacing + 1) * spacing
        }
    }
}
