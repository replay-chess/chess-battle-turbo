package tech.playchess.replaychess.feature.game.model

import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.game.LowTimeAlarm
import tech.playchess.replaychess.core.board.model.BoardEvent
import tech.playchess.replaychess.core.chess.game.MoveText
import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.PlayApi
import tech.playchess.replaychess.core.data.api.newIdempotencyKey
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.ChallengeStart
import tech.playchess.replaychess.core.data.model.ClockSeconds
import tech.playchess.replaychess.core.data.model.CompletedGame
import tech.playchess.replaychess.core.data.model.EndMethod
import tech.playchess.replaychess.core.data.model.GameDetail
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.GameStart
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.LegendGame
import tech.playchess.replaychess.core.data.model.LegendReveal
import tech.playchess.replaychess.core.data.model.LegendSummary
import tech.playchess.replaychess.core.data.model.NewChallenge
import tech.playchess.replaychess.core.data.model.NewGame
import tech.playchess.replaychess.core.data.model.NewGameReason
import tech.playchess.replaychess.core.data.model.RatingChange
import tech.playchess.replaychess.core.data.model.Sides
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.ClockPreset
import tech.playchess.replaychess.core.data.route.ColorChoice
import tech.playchess.replaychess.core.data.route.FriendStart
import tech.playchess.replaychess.core.data.route.OnlineStart
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.PlaySetup
import tech.playchess.replaychess.core.data.route.PlayTab
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.realtime.game.BotGameView
import tech.playchess.replaychess.core.realtime.game.ClientGame
import tech.playchess.replaychess.core.realtime.game.GameSignal
import tech.playchess.replaychess.core.realtime.game.GameTiming
import tech.playchess.replaychess.core.realtime.game.GameToastCode
import tech.playchess.replaychess.core.realtime.game.GameToastKind
import tech.playchess.replaychess.core.realtime.game.GameViewState
import tech.playchess.replaychess.core.realtime.game.viewState
import tech.playchess.replaychess.core.realtime.wire.absolutePly
import tech.playchess.replaychess.core.realtime.wire.moveList
import tech.playchess.replaychess.core.realtime.wire.remaining
import tech.playchess.replaychess.core.realtime.wire.viewerSide
import tech.playchess.replaychess.feature.game.bot.BotGame
import tech.playchess.replaychess.feature.game.bot.BotGameStart
import tech.playchess.replaychess.feature.game.copy.GameCopy
import tech.playchess.replaychess.feature.game.copy.GameSpeech
import tech.playchess.replaychess.feature.game.copy.PlaysAs
import tech.playchess.replaychess.feature.game.copy.ResultText
import tech.playchess.replaychess.feature.game.copy.Seats
import kotlin.math.abs

/** Where the screen has to go because of something that happened in the game. */
internal sealed interface GameExit {
    /** Another game takes the place of this one. */
    data class Game(val ref: String) : GameExit
    data class Route(val route: AppRoute) : GameExit
    data class Paywall(val reason: PaywallReason) : GameExit
}

/**
 * One open game on the screen: the controller that runs it, and everything around it that is not the game itself. It lives as
 * long as the screen is on the stack, also below another screen and through a rotation.
 */
internal class GameStage(
    val ref: String,
    val live: LiveController?,
    val device: DeviceController?,
    val controller: GameController,
    /** The game is saved on the server and gets a review. */
    val isOnServer: Boolean,
    val legend: LegendGame?,
    private val positionSlug: String?,
    private val oldRatings: Sides<RatingChange>?,
    val services: GameServices,
    private val scope: CoroutineScope,
) {
    enum class Sheet { Moves, More, Board, Share, Result, Watch }

    enum class Question { Resign, Leave, Abort, Restart }

    val review = ReviewFollower(ref, services.api, services.realtime) { services.clock.nowMillis() }

    var isFlipped: Boolean by mutableStateOf(false)

    /** After the end: the moves instead of the card. */
    var isBrowsing: Boolean by mutableStateOf(false)
        private set
    var sheet: Sheet? by mutableStateOf(null)
    var question: Question? by mutableStateOf(null)

    /** A line about the screen itself, such as "Moves are locked during the study phase". */
    var note: String? by mutableStateOf(null)
        private set

    /** A new challenge is on its way, and what went wrong with the last one. */
    var isChallenging: Boolean by mutableStateOf(false)
        private set
    var challengeError: String? by mutableStateOf(null)
        private set

    /** For the navigator. The screen takes it with [exitTaken]. */
    var exit: GameExit? by mutableStateOf(null)
        private set

    /** What TalkBack says next. */
    var spoken: Speech by mutableStateOf(Speech("", isUrgent = false, 0))
        private set

    /** Counts the moments at which the picture changes although nothing happened: see [nextMoment]. */
    var moment: Int by mutableIntStateOf(0)
        private set

    /** When the line broke, and from when on "Reload Game" is offered (the game's time). */
    var disconnectedSince: Long? by mutableStateOf(null)
        private set

    private var hasShownCard = false
    private var isInSight = false
    private val alarm = LowTimeAlarm()
    private var offset: Long? = null
    private var following: Job? = null
    private val jobs = mutableListOf<Job>()

    data class Speech(val text: String, val isUrgent: Boolean, val number: Int)

    init {
        services.sounds.prepare()
        jobs += scope.launch {
            var last = controller.game
            snapshotFlow { controller.game }.collect { next ->
                if (next !== last) changed(last, next)
                last = next
            }
        }
        jobs += scope.launch { snapshotFlow { nextMoment }.collectLatest(::waitFor) }
        jobs += scope.launch { snapshotFlow { controller.game.toast }.collectLatest { fadeToast() } }
        jobs += scope.launch {
            snapshotFlow { note }.collectLatest {
                if (it != null) {
                    delay(MESSAGE_MILLIS)
                    note = null
                }
            }
        }
        if (device != null) jobs += scope.launch { snapshotFlow { completed }.collect { if (it != null) completionArrived(it) } }
        followReview()
    }

    // Facts

    val state: GameSnapshot get() = controller.game.state
    val mySide: Side? get() = state.viewerSide
    val isBot: Boolean get() = device != null
    val playsAs: PlaysAs? get() = mySide?.let { side -> legend?.let { PlaysAs.of(it, side) } }
    val seats: Seats get() = Seats.of(state, playsAs)
    val hasCoach: Boolean get() = services.session.state.value.me?.flag("coach") == true
    val completed: CompletedGame? get() = services.bots.completed[ref]

    /** The half-moves of this game, without those before its start position. */
    val plies: Int get() = state.moveList.size

    /** How many moves the member made. */
    val myMoves: Int get() = if (Fen.sideToMove(state.startFen) == mySide) (plies + 1) / 2 else plies / 2

    /** What ends the game early, if anything can at this moment. */
    fun wayOut(view: GameViewState): Question? = when {
        !controller.game.isPlayingNow -> null
        view.actions == GameViewState.Actions.Abort || device?.bot?.canAbort == true -> Question.Abort
        state.phase == GameTurnPhase.Playing -> Question.Resign
        else -> null
    }

    private val isAborted: Boolean get() = state.result?.method == EndMethod.Aborted

    /** Aborted games, games of others and games on this phone only have none. */
    val canHaveReview: Boolean get() = isOnServer && mySide != null && !isAborted

    private fun sinceEnd(): Long? = state.result?.endedAt?.let { controller.now - it }

    val wasEndedRecently: Boolean
        get() {
            moment
            return sinceEnd().let { it != null && it < REMATCH_WINDOW }
        }

    val reviewRoute: AppRoute get() = AppRoute.Review(ref, source = "game_over")

    val overModel: GameOverModel get() = GameOverModel.of(review.facts, plies, wasEndedRecently)

    /** The game is over here, but the server could not be told yet. */
    val isSavedOffline: Boolean
        get() {
            moment
            if (device == null || !isOnServer || completed != null || !device.endedHere) return false
            return sinceEnd().let { it != null && it >= DELIVERY_TIME }
        }

    /** The rating before and after, for the member's side. */
    val ratingLine: String?
        get() {
            val change = mySide?.takeIf { !isAborted }?.let { (live?.report?.ratings ?: oldRatings)?.get(it) } ?: return null
            return GameCopy.ratingLine(change.pool, change.before, change.after, change.delta, change.provisional)
        }

    val reveal: LegendReveal? get() = completed?.legend ?: legend?.reveal
    val comparison: LegendSummary? get() = review.facts?.comparison ?: completed?.comparison

    // Life

    /** Whether the person sees this screen. A game against the engine stands still while they do not. */
    fun setInSight(inSight: Boolean) {
        if (inSight == isInSight) return
        isInSight = inSight
        device?.setHidden(!inSight)
        if (inSight) moment++
    }

    fun networkReturned() {
        device?.bot?.connectionReturned()
        followReview()
    }

    fun close() {
        jobs.forEach(Job::cancel)
        following?.cancel()
        controller.close()
    }

    fun exitTaken() {
        exit = null
    }

    fun happened(signal: GameSignal) {
        when (signal) {
            is GameSignal.OpenGame -> exit = GameExit.Game(signal.ref)
            is GameSignal.Rated -> scope.launch { services.session.refresh() }
            // The game on the screen stays as it is: the loader found it a moment ago.
            GameSignal.Ended, GameSignal.NotFound, GameSignal.NotMember -> Unit
        }
    }

    /** Asks about the review as soon as there can be one. */
    private fun followReview() {
        val canCome = isOnServer && state.phase == GameTurnPhase.Ended && canHaveReview && (plies >= GameOverModel.MINIMUM_PLIES || legend != null)
        if (!canCome || following?.isActive == true) return
        val first = live?.report?.review
        if (first?.status == AnalysisStatus.Queued) review.seed(ReviewFacts(AnalysisStatus.Queued, etaSec = first.etaSec, totalPlies = plies))
        val isExpected = wasEndedRecently && plies >= GameOverModel.MINIMUM_PLIES
        following = scope.launch { review.follow(isExpected) }
    }

    private fun completionArrived(answer: CompletedGame) {
        review.seed(ReviewFacts(answer.analysis.status, etaSec = answer.analysis.etaSec, totalPlies = plies, comparison = answer.comparison))
        followReview()
    }

    // What changes

    /** Sounds, haptics and spoken words for a change of the game. */
    private fun changed(old: ClientGame, new: ClientGame) {
        val isEnd = new.state.phase == GameTurnPhase.Ended && old.state.phase != GameTurnPhase.Ended
        if (isInSight) play(GameFeedback.between(old, new, seats, if (isEnd) result(new.viewState(controller.now)) else null))
        disconnectedSince = if (new.isConnectionDown) disconnectedSince ?: controller.now else null
        if (isEnd) {
            question = null
            if (sheet != Sheet.Board) sheet = null
            isBrowsing = false
            followReview()
        }
        if (new.state.moves != old.state.moves) note = null
        checkLowTime()
    }

    private fun play(feedback: GameFeedback) {
        feedback.sounds.forEach { services.sounds.play(it.cue, it.byOpponent) }
        feedback.haptic?.let(services.haptics::perform)
        say(feedback.spoken.joinToString(" "), feedback.isUrgent)
    }

    private fun say(text: String, isUrgent: Boolean = false) {
        if (text.isNotEmpty()) spoken = Speech(text, isUrgent, spoken.number + 1)
    }

    private fun checkLowTime() {
        val me = mySide ?: return
        if (state.tc == null || state.phase != GameTurnPhase.Playing) return
        val left = state.clocks.remaining(me, controller.now)
        if (!alarm.rings(left, isRunning = state.clocks.run == me && state.frozen == null) || !isInSight) return
        services.sounds.play(SoundCue.TenSeconds)
        services.haptics.perform(HapticCue.LowTime)
        say(GameSpeech.LOW_TIME, isUrgent = true)
    }

    private fun tell(text: String) {
        note = text
        say(text)
    }

    // Time

    /**
     * The phone's `elapsedRealtime` for a moment of the clock that runs the game. It stays the same from one picture to the
     * next, so that a countdown does not jump.
     */
    fun until(time: Long): Long {
        val fresh = SystemClock.elapsedRealtime() - controller.now
        val known = offset?.takeIf { abs(it - fresh) <= CLOCK_TOLERANCE } ?: fresh
        offset = known
        return time + known
    }

    val reloadAt: Long? get() = disconnectedSince?.plus(GameTiming.RELOAD_AFTER)

    val canReload: Boolean
        get() {
            moment
            return reloadAt.let { it != null && controller.now >= it }
        }

    /**
     * The next moment that changes the picture by itself, in the game's time: the last five seconds of the study time, ten
     * seconds on the clock, the end of the rematch window.
     */
    private val nextMoment: Long?
        get() {
            moment
            val game = controller.game
            val s = game.state
            val now = controller.now
            val all = mutableListOf<Long>()
            if (s.phase == GameTurnPhase.Study) s.study?.let { all += listOf(it.endsAt - GameTiming.STUDY_LAST, it.endsAt) }
            val run = s.clocks.run
            if (s.phase == GameTurnPhase.Playing && run != null && run == mySide && s.tc != null) {
                all += s.clocks.at + s.clocks.remaining(run, s.clocks.at) - GameTiming.LOW_TIME + 5
            }
            game.restartingAt?.let { all += it }
            if (s.phase == GameTurnPhase.Ended) s.result?.endedAt?.let { all += listOf(it + DELIVERY_TIME, it + REMATCH_WINDOW) }
            reloadAt?.let { all += it }
            return all.filter { it > now }.minOrNull()
        }

    private suspend fun waitFor(next: Long?) {
        if (next == null) return
        while (controller.now < next) delay(next - controller.now)
        moment++
        checkLowTime()
    }

    // Messages

    data class Message(val text: String, val kind: GameToastKind)

    /** The message of the moment. What a zone already says is not said twice. */
    fun message(view: GameViewState): Message? {
        note?.let { return Message(it, GameToastKind.Info) }
        val toast = view.toast ?: return null
        val isSaid = when (toast.code) {
            GameToastCode.OpponentDisconnected -> view.zone == GameViewState.Zone.Disconnected
            GameToastCode.ServerError -> view.zone == GameViewState.Zone.Error
            GameToastCode.PremoveSet -> view.board.ghost?.kind != GameViewState.Ghost.Kind.Premove
            GameToastCode.Hint -> true
            // The line broke again.
            GameToastCode.Reconnected -> controller.game.isConnectionDown
            else -> false
        }
        if (isSaid) return null
        val isShort = toast.params.graceEndsAt.let { it != null && it - controller.now <= SHORT_GRACE }
        return GameCopy.message(toast, seats, state, if (isShort) 10 else 30)?.let { Message(it, toast.kind) }
    }

    /** Takes the message away when it had its time. The caller cancels this with the next message. */
    private suspend fun fadeToast() {
        val toast = controller.game.toast ?: return
        if (toast.code in STICKY) return
        delay(
            when {
                toast.code == GameToastCode.PairCap -> LONG_MESSAGE_MILLIS
                toast.kind == GameToastKind.Bad -> BAD_MESSAGE_MILLIS
                else -> MESSAGE_MILLIS
            },
        )
        controller.clearToast()
    }

    fun dismissMessage() {
        when {
            note != null -> note = null
            controller.game.toast?.code == GameToastCode.PremoveSet -> controller.premove(null)
            else -> controller.clearToast()
        }
    }

    // What the person does

    fun result(view: GameViewState): ResultText? = view.result?.let { GameCopy.result(it, seats, state, lastMoveText) }

    private val lastMoveText: String?
        get() = moveNames(state).lastOrNull()?.let { MoveText.numbered(state.absolutePly, it) }

    fun show(ply: Int?) = controller.view(ply)

    private val shownPly: Int get() = controller.game.view ?: state.absolutePly

    fun step(by: Int) = show(shownPly + by)

    val canStepBack: Boolean get() = shownPly > state.startPly
    val canStepForward: Boolean get() = controller.game.view != null

    fun onBoard(event: BoardEvent) {
        when (event) {
            is BoardEvent.Move -> controller.move(event.move)
            is BoardEvent.Premove -> controller.premove(event.move.uci)
            BoardEvent.PremoveCancelled -> controller.premove(null)
            is BoardEvent.Illegal -> controller.illegal(event.from.name, event.to.name)
            is BoardEvent.Locked -> tell(GameCopy.LOCKED)
            is BoardEvent.Selected -> controller.select(event.square?.name)
            is BoardEvent.PromotionOpened -> controller.openPromotion(event.move)
            is BoardEvent.PromotionCancelled -> controller.cancelPromotion()
        }
    }

    fun toggleBrowsing() {
        if (isBrowsing) show(null)
        isBrowsing = !isBrowsing
    }

    /** On a short screen the card comes as a sheet, by itself only the first time. */
    fun openCardOnce() {
        if (hasShownCard) return
        hasShownCard = true
        sheet = Sheet.Result
    }

    fun showResult() {
        show(null)
        if (hasShownCard) sheet = Sheet.Result else isBrowsing = false
    }

    // Games after this one

    private val isAgainstPerson: Boolean
        get() = !isBot && mySide != null && (state.mode == GameMode.Friend || state.mode == GameMode.Online)

    /** The opponent is still here, and the server takes an offer. */
    val canRematch: Boolean
        get() {
            val s = state
            val me = mySide ?: return false
            return isAgainstPerson && s.phase == GameTurnPhase.Ended && s.rematch == null && s.result != null && !isAborted &&
                !controller.game.rematchClosed && wasEndedRecently && s.players[me.opposite].online
        }

    val canChallengeAgain: Boolean get() = isAgainstPerson && state.rematch == null && !isAborted && !canRematch

    /** Why a new challenge takes the place of the rematch. */
    val rematchNote: String?
        get() = when {
            !canChallengeAgain || state.phase != GameTurnPhase.Ended -> null
            !wasEndedRecently -> "The rematch window has closed"
            state.result?.method == EndMethod.Abandoned -> null
            else -> "${seats.opponent} has left the game"
        }

    /** A new game from this one against the engine: with the colours swapped, or the same again. */
    fun playAgain(kind: BotGameView.Creating) {
        val device = device ?: return
        val me = mySide ?: return
        if (device.creating != null) return
        device.createError = null
        device.creating = kind
        val local = device.bot.game
        val clock = local.timeControl?.let { ClockSeconds(it.initialSeconds, it.incrementSeconds) }
        scope.launch {
            if (!isOnServer) {
                val human = if (kind == BotGameView.Creating.Rematch) me.opposite else me
                leaveFor(services.deviceGames.start(local.line.startFen, human, device.start.botElo, clock).ref)
                return@launch
            }
            val slug = legend?.slug
            val wanted = NewGame(
                mode = if (slug == null) GameMode.Bot else GameMode.LegendBot,
                start = if (slug == null) GameStart.RandomPosition else GameStart.LegendPosition(slug),
                tc = clock,
                parentGameRef = ref,
                reason = if (kind == BotGameView.Creating.Rematch) NewGameReason.Rematch else NewGameReason.Restart,
            )
            try {
                leaveFor(services.api.send(PlayApi.createGame(wanted, newIdempotencyKey())).data.game.ref)
            } catch (e: ApiException) {
                device.creating = null
                device.createError = e.error
                e.error.paywallReason?.let { exit = GameExit.Paywall(it) }
                // The server's game is not what this screen shows: take its state, so that the next try works.
                if (!e.error.isConnectionProblem) device.bot.refresh()
            }
        }
    }

    private fun leaveFor(next: String) {
        val wasRunning = device?.bot?.game?.hasEnded == false
        close()
        // The server gave up the running game for the new one; its journal must not come back.
        if (wasRunning) services.bots.remove(ref)
        exit = GameExit.Game(next)
    }

    private val preset: ClockPreset? get() = ClockPreset.parse(state.tc?.label)

    private val friendSetup: PlaySetup
        get() = PlaySetup(
            tab = PlayTab.Friend,
            position = positionSlug,
            clock = preset,
            friendStart = if (positionSlug == null) FriendStart.Start else FriendStart.Legend,
            rated = state.rated,
            source = "game_over",
        )

    /** The hub or the queue that makes the next game like this one. */
    val newGameRoute: AppRoute
        get() = when (state.mode) {
            GameMode.Online -> preset?.let { AppRoute.Queue(it, start = if (state.position != null) OnlineStart.Legend else OnlineStart.Start) }
                ?: AppRoute.Play(PlaySetup(tab = PlayTab.Online, source = "game_over"))
            GameMode.Friend -> AppRoute.Play(friendSetup)
            GameMode.Tournament -> state.tournament?.let { AppRoute.Tournament(it.slug) } ?: AppRoute.Tournaments()
            GameMode.Bot, GameMode.LegendBot, GameMode.Unknown ->
                AppRoute.Play(PlaySetup(tab = if (legend != null) PlayTab.Legend else PlayTab.Bot, clock = preset, source = "game_over"))
        }

    /** A link with the same settings and swapped colours, for the same opponent; or the same link again with [isFreshLink]. */
    fun challengeAgain(isFreshLink: Boolean = false) {
        val me = mySide ?: return
        if (isChallenging) return
        challengeError = null
        val clock = preset
        if (clock == null || (positionSlug == null && state.startFen != INITIAL_FEN)) {
            // A clock or a start that a link cannot have is chosen in the hub.
            exit = GameExit.Route(AppRoute.Play(friendSetup))
            return
        }
        isChallenging = true
        val side = if (isFreshLink) me else me.opposite
        val challenge = NewChallenge(
            startFrom = if (positionSlug == null) ChallengeStart.Start else ChallengeStart.Legend,
            positionSlug = positionSlug,
            tc = clock.key,
            color = if (side == Side.WHITE) ColorChoice.White else ColorChoice.Black,
            rated = state.rated,
            rematchOf = ref.takeUnless { isFreshLink },
        )
        scope.launch {
            try {
                exit = GameExit.Route(AppRoute.ChallengeShare(services.api.send(PlayApi.createChallenge(challenge, newIdempotencyKey())).data.code))
            } catch (e: ApiException) {
                e.error.paywallReason?.let { exit = GameExit.Paywall(it) }
                challengeError = GameCopy.CHALLENGE_FAILED
            } finally {
                isChallenging = false
            }
        }
    }

    companion object {
        private const val REMATCH_WINDOW = 60_000L

        /** So long the end may travel before the card says that it is only saved here. */
        private const val DELIVERY_TIME = 4_000L
        private const val SHORT_GRACE = 11_000L
        private const val CLOCK_TOLERANCE = 40L
        private const val MESSAGE_MILLIS = 4_000L
        private const val BAD_MESSAGE_MILLIS = 6_000L
        private const val LONG_MESSAGE_MILLIS = 12_000L

        private val STICKY = setOf(
            GameToastCode.PremoveSet,
            GameToastCode.OpponentDisconnected,
            GameToastCode.StudyReconnect,
            GameToastCode.RematchAccepted,
        )

        /** A live game, or one to watch. [reopen]: load the game over HTTP and show it again. */
        fun live(detail: GameDetail, services: GameServices, scope: CoroutineScope, reopen: suspend () -> Unit): GameStage {
            lateinit var stage: GameStage
            val controller = LiveController(services.live.get().open(detail), services.clock, scope, reopen) { stage.happened(it) }
            stage = GameStage(
                ref = detail.snapshot.ref,
                live = controller,
                device = null,
                controller = controller,
                isOnServer = true,
                legend = null,
                positionSlug = detail.positionSlug,
                oldRatings = detail.ratings,
                services = services,
                scope = scope,
            )
            return stage
        }

        /** A game against the engine. [base]: the server's copy, or a picture of a game that only this phone has. */
        fun device(
            start: BotGameStart,
            bot: BotGame,
            base: GameSnapshot,
            positionSlug: String?,
            now: () -> Long,
            services: GameServices,
            scope: CoroutineScope,
        ): GameStage {
            val controller = DeviceController(start, bot, base, now)
            return GameStage(
                ref = start.ref,
                live = null,
                device = controller,
                controller = controller,
                isOnServer = start.isOnServer,
                legend = base.legend,
                positionSlug = positionSlug,
                oldRatings = null,
                services = services,
                scope = scope,
            )
        }

        /** The moves in short notation. They only ever grow, and are read several times for one picture. */
        fun moveNames(state: GameSnapshot): List<String> {
            val known = lastNames
            if (known.startFen == state.startFen && known.moves == state.moves) return known.sans
            val sans = GameLine.replay(state.startFen, state.moves).lineOrNull?.sans.orEmpty()
            lastNames = Names(state.startFen, state.moves, sans)
            return sans
        }

        private class Names(val startFen: String, val moves: String, val sans: List<String>)

        @Volatile
        private var lastNames = Names("", "", emptyList())
    }
}
