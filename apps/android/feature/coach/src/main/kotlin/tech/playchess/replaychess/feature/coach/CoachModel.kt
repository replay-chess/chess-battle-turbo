package tech.playchess.replaychess.feature.coach

import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.assisted.Assisted
import dagger.assisted.AssistedFactory
import dagger.assisted.AssistedInject
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.board.model.BoardTransition
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.CoachApi
import tech.playchess.replaychess.core.data.api.CoachEvent
import tech.playchess.replaychess.core.data.api.GamesApi
import tech.playchess.replaychess.core.data.api.newIdempotencyKey
import tech.playchess.replaychess.core.data.di.AppScope
import tech.playchess.replaychess.core.data.model.AiPermission
import tech.playchess.replaychess.core.data.model.AiPreferences
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.ArrowTone
import tech.playchess.replaychess.core.data.model.CoachAnnotation
import tech.playchess.replaychess.core.data.model.CoachContext
import tech.playchess.replaychess.core.data.model.CoachFallback
import tech.playchess.replaychess.core.data.model.CoachKind
import tech.playchess.replaychess.core.data.model.CoachMessageStatus
import tech.playchess.replaychess.core.data.model.CoachPhase
import tech.playchess.replaychess.core.data.model.CoachQuestion
import tech.playchess.replaychess.core.data.model.CoachQuota
import tech.playchess.replaychess.core.data.model.CoachScope
import tech.playchess.replaychess.core.data.model.CoachSuggestion
import tech.playchess.replaychess.core.data.model.PlyExplain
import tech.playchess.replaychess.core.data.model.PlyView
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.PersonFiles
import tech.playchess.replaychess.core.data.service.PreferencesStore
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.entitlement
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.generated.RcArrowColor
import tech.playchess.replaychess.core.designsystem.generated.RcHighlight
import tech.playchess.replaychess.core.designsystem.generated.RcLightColors
import tech.playchess.replaychess.core.realtime.user.UserEvent

/** What the coach talks about: a position of one game, or the person's games in general when [gameRef] is null. */
internal data class CoachLink(val gameRef: String? = null, val ply: Int? = null, val explain: Boolean = false, val question: String? = null)

/** Asks the coach and reads the answer while it is written. `CoachStream` does it. */
internal interface CoachAnswers {
    fun ask(question: CoachQuestion): Flow<CoachEvent>

    fun retry(coachMessageRef: String): Flow<CoachEvent>
}

/** What the server tells while the app is connected. */
internal class CoachNews(
    val events: Flow<UserEvent>,
    /** Something may have been missed: load again. */
    val resync: Flow<Unit>,
)

/** A conversation with the coach. */
@HiltViewModel(assistedFactory = CoachModel.Factory::class)
internal class CoachModel @AssistedInject constructor(
    @Assisted val link: CoachLink,
    private val api: ApiClient,
    private val coach: CoachAnswers,
    private val session: SessionStore,
    private val prefs: PreferencesStore,
    private val files: PersonFiles,
    private val clock: ServerClock,
    private val analytics: Analytics,
    @param:AppScope private val lasting: CoroutineScope,
    news: CoachNews,
) : ViewModel() {
    sealed interface Phase {
        data object Loading : Phase

        /** Nothing goes to the coach before the person allowed it (rulings R16, R33). */
        data object NeedsPermission : Phase

        data object Ready : Phase

        /** The analysis is not done. */
        data object NotReady : Phase

        /** General: no analysed game yet. */
        data object NoGames : Phase

        data object Missing : Phase

        data class Locked(val reason: PaywallReason) : Phase

        data class Failed(val error: ApiError) : Phase
    }

    /** A note above the composer that goes away by itself or with the next question. */
    sealed interface Notice {
        data object IllegalMove : Notice

        data object InFlight : Notice

        data object Gone : Notice

        /** Too many questions in a minute. */
        data class Burst(val until: Long) : Notice
    }

    var phase: Phase by mutableStateOf(Phase.Loading)
        private set
    var context: CoachContext? by mutableStateOf(null)
        private set

    /** Older conversations, then what was asked during this visit. */
    var turns: List<CoachTurn> by mutableStateOf(emptyList())
        private set
    var quota: CoachQuota? by mutableStateOf(null)
        private set

    /** The turn whose answer is being written. */
    var active: String? by mutableStateOf(null)
        private set
    var isStopping: Boolean by mutableStateOf(false)
        private set
    var notice: Notice? by mutableStateOf(null)
        private set

    /** The move of the what-if question, until "Back to Position". */
    var whatIf: UciMove? by mutableStateOf(null)
        private set

    /** The answer whose arrows are on the board. */
    var shown: String? by mutableStateOf(null)
        private set
    val draft = TextFieldState()

    private var isMoving by mutableStateOf(false)
    private var isExplainOpen by mutableStateOf(link.explain)
    private var cursor: String? by mutableStateOf(null)

    /** General: the game on the board, for a what-if question. */
    private var boardGame: String? by mutableStateOf(null)
    private var ply = link.ply
    private var thread: String? = null
    private var isLoadingOlder = false
    private var answering: Job? = null
    private var recovery: Job? = null
    private var pendingFallback: CoachFallback? = null
    private var savedDraft = ""
    private val loading = Mutex()

    val isGeneral: Boolean get() = link.gameRef == null
    val view: PlyView? get() = context?.plyView
    val maxQuestion: Int get() = context?.limits?.questionMaxChars ?: MAX_QUESTION
    val isPaused: Boolean get() = quota?.let { it.isUsedUp && (it.resetsAt.isoMillis() ?: Long.MAX_VALUE) > clock.nowMillis() } ?: false
    val hasOlder: Boolean get() = cursor != null

    /** No answer is being written and nothing forbids a question. Being offline is for the screen to know. */
    val canAsk: Boolean
        get() {
            val burst = notice as? Notice.Burst
            return phase == Phase.Ready && active == null && !isPaused && !isMoving && notice != Notice.Gone &&
                (burst == null || burst.until <= clock.nowMillis())
        }
    val question: String get() = CoachText.clean(draft.text)
    val canSend: Boolean get() = canAsk && question.isNotEmpty() && question.length <= maxQuestion

    /** The card that offers the explanation of the move the person came from. */
    val explain: PlyExplain? get() = view?.explain?.takeIf { isExplainOpen }

    init {
        viewModelScope.launch { load() }
        viewModelScope.launch { snapshotFlow { draft.text.toString() }.drop(1).collectLatest { delay(DRAFT_MILLIS); keepDraft(it) } }
        // Bought, renewed or ended meanwhile.
        viewModelScope.launch {
            session.state.map { it.lockedReason }.distinctUntilChanged().drop(1).collect { if (active == null) load() }
        }
        viewModelScope.launch { news.resync.collect { if (active == null) load() } }
        viewModelScope.launch {
            news.events.collect { event ->
                val game = when (event) {
                    is UserEvent.AnalysisDone -> event.gameRef
                    is UserEvent.AnalysisFailed -> event.gameRef
                    else -> return@collect
                }
                if (phase == Phase.NotReady && (isGeneral || game == link.gameRef)) load()
            }
        }
    }

    // Loading

    suspend fun load() = loading.withLock {
        session.state.value.lockedReason?.let {
            phase = Phase.Locked(it)
            return@withLock
        }
        if (!isAllowed()) {
            phase = Phase.NeedsPermission
            return@withLock
        }
        if (phase == Phase.NeedsPermission || phase is Phase.Failed) phase = Phase.Loading
        val request = link.gameRef?.let { CoachApi.gameContext(it, ply, isExplainOpen) } ?: CoachApi.generalContext()
        try {
            val fresh = api.send(request).data
            if (context == null) files.read(draftFile)?.let { savedDraft = it; if (draft.text.isEmpty()) draft.setTextAndPlaceCursorAtEnd(it) }
            take(fresh)
        } catch (e: ApiException) {
            val reason = e.error.paywallReason
            when {
                e.error.reason == NO_PERMISSION -> phase = Phase.NeedsPermission
                reason != null -> phase = Phase.Locked(reason)
                context != null -> if (phase == Phase.Loading) phase = readiness(context!!)
                e.error.code == ApiErrorCode.NOT_FOUND || e.error.code == ApiErrorCode.FORBIDDEN -> phase = Phase.Missing
                else -> phase = Phase.Failed(e.error)
            }
        }
    }

    fun tryAgain() {
        viewModelScope.launch { load() }
    }

    /** The person may have allowed it on another device, and the preferences may still be on their way. */
    private suspend fun isAllowed(): Boolean {
        val known = prefs.preferences.value.ai
        if (known.allowed || known.permission != AiPermission.Unset) return known.allowed
        prefs.refresh()
        return prefs.preferences.value.ai.allowed
    }

    private fun take(fresh: CoachContext) {
        context = fresh
        quota = fresh.quota
        thread = fresh.thread?.ref ?: thread
        ply = fresh.plyView?.ply ?: ply
        // What was asked during this visit stays as it is, also when the server has it by now.
        val live = turns.filter { it.ask != null }
        val known = live.flatMap { listOfNotNull(it.userRef, it.answer?.ref) }.toSet()
        turns = CoachTurn.of(fresh.messages.filter { it.ref !in known }) + live
        cursor = fresh.nextCursor
        phase = readiness(fresh)
        if (phase != Phase.Ready) return
        // An answer that another device or the last visit began.
        turns.lastOrNull()?.let { if (active == null && recovery?.isActive != true && it.answer?.isWorking == true) recover(it.id) }
        if (isGeneral && boardGame == null) viewModelScope.launch { findBoardGame() }
    }

    private fun readiness(context: CoachContext): Phase {
        val status = context.analysis.status
        return when {
            isGeneral && context.plyView == null ->
                if (status == AnalysisStatus.None || status == AnalysisStatus.Unknown) Phase.NoGames else Phase.NotReady
            status == AnalysisStatus.Done && context.plyView != null -> Phase.Ready
            else -> Phase.NotReady
        }
    }

    /** The server does not say which game the general board shows: it is the newest analysed one. */
    private suspend fun findBoardGame() {
        val name = context?.latestGame?.opponentName ?: return
        val games = try {
            api.send(GamesApi.mine()).data
        } catch (_: ApiException) {
            return
        }
        boardGame = games.firstOrNull { it.analysisStatus == AnalysisStatus.Done }?.takeIf { it.opponent.name == name }?.ref
    }

    suspend fun loadOlder() {
        val thread = thread ?: return
        val before = cursor ?: return
        if (isLoadingOlder) return
        isLoadingOlder = true
        try {
            val page = api.send(CoachApi.messages(thread, before)).data
            val known = turns.flatMap { listOfNotNull(it.id, it.answer?.ref) }.toSet()
            turns = CoachTurn.of(page.items.filter { it.ref !in known }) + turns
            cursor = page.nextCursor
        } catch (_: ApiException) {
            // The questions that are here stay; scrolling up again tries again.
        } finally {
            isLoadingOlder = false
        }
    }

    // Permission

    fun allow() {
        prefs.update { it.copy(ai = AiPreferences(AiPermission.Allowed, AiPreferences.CURRENT_VERSION)) }
        phase = Phase.Loading
        viewModelScope.launch {
            // The server has to know before the first question.
            prefs.flush()
            load()
        }
    }

    fun decline() = prefs.update { it.copy(ai = AiPreferences(AiPermission.Declined, AiPreferences.CURRENT_VERSION)) }

    // Asking

    fun send() {
        if (!canSend) return
        val text = question
        draft.clearText()
        ask(CoachKind.Typed, text)
    }

    /** The question that came with the link. The screen asks once, also after the phone took the app out of memory. */
    fun askLinked() {
        link.question?.let { ask(CoachKind.Typed, it) }
    }

    fun ask(suggestion: CoachSuggestion) = ask(CoachKind.Chip, suggestion.label, chipKey = suggestion.key)

    fun askExplanation() {
        explain?.let { ask(CoachKind.Explain, it.question) }
    }

    val canAskWhatIf: Boolean get() = !isGeneral || boardGame != null

    /** A move on the coach's board asks "What if Nd5?" */
    fun play(move: UciMove) {
        val fen = view?.position?.fen ?: return
        if (!canAsk || !canAskWhatIf) return
        val played = runCatching { Chess(fen) }.getOrNull()?.play(move) ?: return
        whatIf = move
        shown = null
        ask(CoachKind.WhatIf, "What if ${played.san}?", whatIfUci = played.uci)
    }

    fun illegal() {
        notice = Notice.IllegalMove
        viewModelScope.launch {
            delay(NOTE_MILLIS)
            if (notice == Notice.IllegalMove) notice = null
        }
    }

    fun backToPosition() {
        whatIf = null
    }

    private fun ask(kind: CoachKind, question: String, chipKey: String? = null, whatIfUci: String? = null) {
        val text = CoachText.clean(question).take(maxQuestion)
        if (!canAsk || text.isEmpty()) return
        val game = if (isGeneral) boardGame.takeIf { kind == CoachKind.WhatIf } else link.gameRef
        val at = view?.ply.takeIf { game != null }
        val body = CoachQuestion(
            clientId = newIdempotencyKey(),
            scope = if (isGeneral) CoachScope.General else CoachScope.Game,
            threadRef = thread,
            gameRef = game,
            ply = at,
            kind = kind,
            chipKey = chipKey,
            question = text,
            whatIfUci = whatIfUci,
        )
        if (kind != CoachKind.WhatIf) whatIf = null
        if (kind == CoachKind.Explain) isExplainOpen = false
        turns += CoachTurn(body.clientId, text, ask = body, answer = CoachAnswer(ply = at, state = CoachAnswer.State.Thinking()))
        analytics.track("coach_question_asked", mapOf("kind" to kind.key, "scope" to body.scope.key))
        begin(body.clientId)
    }

    /** "Try Again" */
    fun retry(id: String) {
        val answer = turn(id)?.answer
        if (!canAsk || answer?.canRetry != true) return
        update(id) { CoachAnswer(ref = it.ref, ply = it.ply, state = CoachAnswer.State.Thinking()) }
        begin(id)
    }

    private fun begin(id: String) {
        notice = null
        recovery?.cancel()
        active = id
        isStopping = false
        pendingFallback = null
        answering = viewModelScope.launch { answer(id) }
    }

    private suspend fun answer(id: String) {
        val waitsUntil = clock.nowMillis() + IN_FLIGHT_MILLIS
        var refusals = 0
        while (active == id) {
            val turn = turn(id) ?: break
            val ref = turn.answer?.ref
            try {
                val answer = if (ref != null) coach.retry(ref) else coach.ask(turn.ask ?: break)
                answer.collect { event ->
                    if (notice == Notice.InFlight) notice = null
                    if (active == id) apply(event, id)
                }
                break
            } catch (e: ApiException) {
                if (active != id) return
                if (e.error.reason == NO_PERMISSION && prefs.preferences.value.ai.allowed && refusals < MOST_REFUSALS) {
                    // "Allow" was pressed a moment ago and is not saved yet.
                    refusals++
                    delay(1_000)
                } else if (e.error.code == ApiErrorCode.IN_FLIGHT && clock.nowMillis() < waitsUntil) {
                    // The same question again: it is counted once.
                    notice = Notice.InFlight
                    delay(e.error.retryAfterSeconds?.times(1_000L) ?: 2_000L)
                } else {
                    failed(id, e.error)
                    break
                }
            }
        }
        if (active == id) active = null
        isStopping = false
        // The membership ended while the coach was answering.
        session.state.value.lockedReason?.let { phase = Phase.Locked(it) }
    }

    private fun turn(id: String): CoachTurn? = turns.firstOrNull { it.id == id }

    private fun update(id: String, change: (CoachAnswer) -> CoachAnswer) {
        turns = turns.map { if (it.id == id && it.answer != null) it.copy(answer = change(it.answer)) else it }
    }

    private fun apply(event: CoachEvent, id: String) {
        when (event) {
            is CoachEvent.Started -> {
                thread = event.meta.threadRef
                turns = turns.map { if (it.id == id) it.copy(userRef = event.meta.userMessageRef) else it }
                update(id) { it.copy(ref = event.meta.coachMessageRef, isReplay = event.meta.replay) }
            }
            is CoachEvent.Working -> update(id) {
                when (event.work.phase) {
                    CoachPhase.Rechecking -> it.copy(state = CoachAnswer.State.Rechecking)
                    CoachPhase.Writing -> if (it.sentences.isEmpty()) it else it.copy(state = CoachAnswer.State.Writing)
                    else -> it.copy(state = CoachAnswer.State.Thinking(event.work.label))
                }
            }
            is CoachEvent.Sentence -> {
                val sentence = event.sentence
                // One is missing: what follows would not read right.
                if (turn(id)?.answer?.sentences?.size != sentence.i) throw ApiException(ApiError(ApiErrorCode.NETWORK, "A sentence is missing"))
                if (sentence.verified) {
                    update(id) {
                        it.copy(sentences = it.sentences + CoachAnswer.Sentence(sentence.text, sentence.checks), state = CoachAnswer.State.Writing)
                    }
                }
            }
            is CoachEvent.Annotated -> update(id) { it.with(event.annotation) }
            is CoachEvent.Retracted -> update(id) {
                it.copy(sentences = it.sentences.take(event.retraction.fromIndex.coerceAtLeast(0)), state = CoachAnswer.State.Rechecking)
            }
            is CoachEvent.FellBack -> pendingFallback = event.fallback
            is CoachEvent.Quota -> quota = event.quota
            is CoachEvent.Finished -> update(id) {
                val end = if (event.done.stopped) CoachAnswer.State.Stopped else pendingFallback?.let(CoachAnswer.State::Fallback) ?: CoachAnswer.State.Complete
                it.copy(isVerified = event.done.verified, state = end)
            }
            is CoachEvent.Failed -> update(id) {
                it.copy(isRetryable = event.failure.retryable, state = CoachAnswer.State.Failed(CoachText.COULD_NOT_ANSWER))
            }
        }
    }

    /** Nothing came, or the answer broke off. */
    private fun failed(id: String, error: ApiError) {
        val hasBegun = turn(id)?.answer?.ref != null
        val reason = error.paywallReason
        val isNotDone = error.code == ApiErrorCode.CONFLICT && error.reason == "analysis_not_done"
        when {
            hasBegun && (error.isConnectionProblem || error.status >= 500) -> {
                update(id) {
                    val note = if (it.sentences.isEmpty()) CoachText.COULD_NOT_ANSWER else CoachText.CONNECTION_LOST
                    it.copy(state = CoachAnswer.State.Failed(note))
                }
                recover(id)
            }
            error.reason == NO_PERMISSION -> {
                takeBack(id)
                phase = Phase.NeedsPermission
            }
            reason != null -> {
                takeBack(id)
                phase = Phase.Locked(reason)
            }
            error.code == ApiErrorCode.RATE_LIMITED -> {
                takeBack(id)
                notice = Notice.Burst(clock.nowMillis() + (error.retryAfterSeconds ?: 60) * 1_000L)
            }
            error.code == ApiErrorCode.FAIR_USE_LIMIT || isNotDone -> {
                takeBack(id)
                viewModelScope.launch { load() }
            }
            error.code == ApiErrorCode.ILLEGAL_MOVES || error.code == ApiErrorCode.ILLEGAL_POSITION -> {
                takeBack(id)
                illegal()
            }
            error.code == ApiErrorCode.NOT_FOUND -> {
                takeBack(id)
                notice = Notice.Gone
            }
            else -> {
                val isFinal = error.code == ApiErrorCode.CONFLICT && error.reason == "not_retryable"
                update(id) { it.copy(isRetryable = it.isRetryable && !isFinal, state = CoachAnswer.State.Failed(CoachText.COULD_NOT_ANSWER)) }
                // "already_completed": the answer is there.
                if (error.code == ApiErrorCode.CONFLICT && !isFinal && hasBegun) recover(id)
            }
        }
    }

    /** The question was not taken: it goes back to where it came from. */
    private fun takeBack(id: String) {
        val turn = turn(id) ?: return
        when (turn.ask?.kind) {
            CoachKind.Typed -> if (draft.text.isEmpty()) draft.setTextAndPlaceCursorAtEnd(turn.question.orEmpty())
            CoachKind.Explain -> isExplainOpen = true
            CoachKind.WhatIf -> whatIf = null
            CoachKind.Chip, null -> Unit
        }
        turns = turns.filter { it.id != id }
    }

    /** Reads the answer that the server has by now. It closes a dead one after ninety seconds. */
    private fun recover(id: String) {
        val ref = turn(id)?.answer?.ref ?: return
        recovery?.cancel()
        recovery = viewModelScope.launch {
            repeat(MOST_LOOKS) {
                val message = try {
                    api.send(CoachApi.message(ref)).data
                } catch (_: ApiException) {
                    null
                }
                when (message?.status) {
                    CoachMessageStatus.Complete, CoachMessageStatus.Fallback, CoachMessageStatus.Aborted -> {
                        update(id) { CoachAnswer.of(message) }
                        return@launch
                    }
                    CoachMessageStatus.Failed, CoachMessageStatus.Unknown -> {
                        giveUp(id)
                        return@launch
                    }
                    CoachMessageStatus.Streaming, null -> delay(LOOK_MILLIS)
                }
            }
            giveUp(id)
        }
    }

    private fun giveUp(id: String) = update(id) { if (it.isWorking) it.copy(state = CoachAnswer.State.Failed(CoachText.COULD_NOT_ANSWER)) else it }

    /** "Stop": the checked sentences stay. */
    fun stop() {
        val id = active ?: return
        if (isStopping) return
        isStopping = true
        viewModelScope.launch {
            tellToStop(id)
            // The stream ends by itself with what was stopped. If not, it is closed.
            delay(STOP_MILLIS)
            if (active != id) return@launch
            answering?.cancel()
            active = null
            isStopping = false
            update(id) { it.copy(state = CoachAnswer.State.Stopped) }
        }
    }

    private suspend fun tellToStop(id: String) {
        try {
            api.send(CoachApi.stop(turn(id)?.answer?.ref ?: id))
        } catch (_: ApiException) {
            // The answer ends by itself.
        }
    }

    /** Back in front. A stream that broke meanwhile recovers by itself; limits and the analysis may have changed. */
    fun shown() {
        if (active == null && phase != Phase.NeedsPermission && phase != Phase.Loading) tryAgain()
    }

    /** The limit is over, or a minute has passed. */
    fun unlock() {
        val now = clock.nowMillis()
        if ((notice as? Notice.Burst)?.let { it.until <= now } == true) notice = null
        if (quota?.let { it.isUsedUp && (it.resetsAt.isoMillis() ?: Long.MAX_VALUE) <= now } == true) tryAgain()
    }

    // The board

    /** What an answer can draw on the board that is shown. */
    fun drawing(answer: CoachAnswer): CoachAnnotation? {
        val view = view ?: return null
        return if (answer.ply == view.ply) CoachDrawing.of(answer, view.position.fen) else null
    }

    /** The answer is about another position of this game. */
    fun isElsewhere(answer: CoachAnswer): Boolean = !isGeneral && answer.ply != null && view != null && answer.ply != view?.ply

    fun toggleDrawing(id: String) {
        shown = if (shown == id) null else id
        whatIf = null
    }

    /** "Go to This Position" */
    fun open(id: String) {
        val answer = turn(id)?.answer ?: return
        if (active != null || isMoving) return
        isMoving = true
        ply = answer.ply ?: ply
        isExplainOpen = false
        whatIf = null
        viewModelScope.launch {
            load()
            shown = id.takeIf { drawing(answer) != null }
            isMoving = false
        }
    }

    val board: BoardModel? by derivedStateOf(::drawnBoard)

    private fun drawnBoard(): BoardModel? {
        val position = view?.position ?: return null
        val chess = runCatching { Chess(position.fen) }.getOrNull()
        val drawing = shown?.let(::turn)?.answer?.let(::drawing)
        val arrows = drawing?.arrows.orEmpty().mapNotNull { arrow ->
            val from = Square.parse(arrow.from) ?: return@mapNotNull null
            Square.parse(arrow.to)?.let { BoardArrow(from, it, arrow.tone.paint) }
        }
        return BoardModel(
            fen = position.fen,
            orientation = position.orient,
            lastMove = position.lastMove?.let { UciMove.parse(it.from + it.to) },
            check = chess?.takeIf { it.isCheck }?.let { it.king(it.turn) },
            highlights = drawing?.squares.orEmpty().mapNotNull { Square.parse(it) }.associateWith { RcHighlight.Yellow },
            arrows = listOfNotNull(whatIf?.let(::BoardArrow)) + arrows,
            input = if (chess != null && canAsk && canAskWhatIf) BoardInput.Move(chess.turn, chess.destinations()) else BoardInput.None,
            transition = BoardTransition.Review,
        )
    }

    val boardLabel: String get() = CoachText.board(view?.position?.label.orEmpty(), canAsk && canAskWhatIf)

    // The end

    private val draftFile get() = "coach-draft-${link.gameRef ?: "general"}"

    private suspend fun keepDraft(text: String) {
        val kept = text.take(2 * maxQuestion)
        if (context == null || kept == savedDraft) return
        savedDraft = kept
        files.write(draftFile, kept.ifEmpty { null })
    }

    /** The person left: the question they were writing stays, an answer nobody waits for ends. */
    override fun onCleared() {
        val text = draft.text.toString()
        val open = active
        lasting.launch {
            keepDraft(text)
            if (open != null) tellToStop(open)
        }
    }

    @AssistedFactory
    interface Factory {
        fun create(link: CoachLink): CoachModel
    }

    private companion object {
        const val NO_PERMISSION = "ai_permission_required"
        const val MAX_QUESTION = 500
        const val DRAFT_MILLIS = 300L
        const val NOTE_MILLIS = 2_500L
        const val STOP_MILLIS = 2_000L
        const val IN_FLIGHT_MILLIS = 100_000L
        const val MOST_REFUSALS = 5
        const val LOOK_MILLIS = 3_000L
        const val MOST_LOOKS = 30
    }
}

/** Why this person sees no member part. Null for a member, and before the session is known. */
private val SessionState.lockedReason: PaywallReason? get() = entitlement?.takeUnless { it.entitled }?.paywallReason

private val ArrowTone.paint: BoardArrow.Paint
    get() = when (this) {
        ArrowTone.BestLine -> BoardArrow.Paint.Line(RcArrowColor.Pv1)
        ArrowTone.SecondLine -> BoardArrow.Paint.Line(RcArrowColor.Pv2)
        ArrowTone.Bad -> BoardArrow.Paint.Custom(RcLightColors.bad)
        ArrowTone.Neutral -> BoardArrow.Paint.Standard
    }
