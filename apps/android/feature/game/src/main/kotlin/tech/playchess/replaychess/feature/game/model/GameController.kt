package tech.playchess.replaychess.feature.game.model

import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.chess.game.LocalPhase
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.model.DrawOffer
import tech.playchess.replaychess.core.data.model.GameClocks
import tech.playchess.replaychess.core.data.model.GameEnd
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.Sides
import tech.playchess.replaychess.core.data.model.StudyPhase
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.ServerClock
import tech.playchess.replaychess.core.realtime.game.BotGameView
import tech.playchess.replaychess.core.realtime.game.ClientGame
import tech.playchess.replaychess.core.realtime.game.GameAction
import tech.playchess.replaychess.core.realtime.game.GameSignal
import tech.playchess.replaychess.core.realtime.game.GameToast
import tech.playchess.replaychess.core.realtime.game.GameToastCode
import tech.playchess.replaychess.core.realtime.game.LiveGame
import tech.playchess.replaychess.core.data.model.SquarePair
import tech.playchess.replaychess.core.realtime.game.reduceGame
import tech.playchess.replaychess.core.realtime.wire.GameEvent
import tech.playchess.replaychess.core.realtime.wire.viewerSide
import tech.playchess.replaychess.feature.game.bot.BotGame
import tech.playchess.replaychess.feature.game.bot.BotGameEvent
import tech.playchess.replaychess.feature.game.bot.BotGameStart
import tech.playchess.replaychess.feature.game.bot.toModel
import tech.playchess.replaychess.core.chess.rules.EndMethod as ChessEndMethod

/** The viewer plays, and it is not over. */
internal val ClientGame.isPlayingNow: Boolean
    get() = side != null && (state.phase == GameTurnPhase.Study || state.phase == GameTurnPhase.FirstMove || state.phase == GameTurnPhase.Playing)

/** What the screen can do with a game, against people or against the engine. [game] is Compose state. */
internal interface GameController {
    val game: ClientGame

    /** The time of the clock that runs this game. */
    val now: Long

    fun move(move: UciMove)
    fun openPromotion(move: UciMove)
    fun cancelPromotion()

    /** Null takes the premove back. */
    fun premove(uci: String?)
    fun illegal(from: String, to: String)
    fun select(square: String?)

    /** An absolute ply; null goes back to the live position. */
    fun view(ply: Int?)
    fun ready()
    fun abort()
    fun resign()
    fun offerDraw()
    fun answerDraw(accept: Boolean)
    fun offerRematch()
    fun answerRematch(accept: Boolean)
    fun cancelRematch()
    fun clearToast()

    /** "Reload Game". */
    suspend fun reload()
    fun close()
}

/** A game against a person, or one to watch: [LiveGame] in the shape of the screen. */
internal class LiveController(
    private val live: LiveGame,
    private val clock: ServerClock,
    scope: CoroutineScope,
    /** Joins again when the socket cannot help. */
    private val reopen: suspend () -> Unit,
    onSignal: (GameSignal) -> Unit,
) : GameController {
    override var game: ClientGame by mutableStateOf(live.game.value)
        private set

    /** Ratings, arena points and the first word on the review, a moment after the end. */
    var report: GameEvent.Result? by mutableStateOf(live.result.value)
        private set

    private val jobs: List<Job> = listOf(
        scope.launch { live.game.collect { game = it } },
        scope.launch { live.result.collect { report = it } },
        scope.launch { live.signals.collect(onSignal) },
    )

    override val now: Long get() = clock.nowMillis()

    override fun move(move: UciMove) = live.move(move.uci)
    override fun openPromotion(move: UciMove) = live.move(move.from.name + move.to.name)
    override fun cancelPromotion() = live.cancelPromotion()
    override fun premove(uci: String?) = if (uci == null) live.cancelPremove() else live.premove(uci)
    override fun illegal(from: String, to: String) = live.illegalMove(from, to)
    override fun select(square: String?) = live.select(square)
    override fun view(ply: Int?) = live.view(ply)
    override fun ready() = live.ready()
    override fun abort() = live.abort()
    override fun resign() = live.resign()
    override fun offerDraw() = live.offerDraw()
    override fun answerDraw(accept: Boolean) = live.answerDraw(accept)
    override fun offerRematch() = live.offerRematch()
    override fun answerRematch(accept: Boolean) = live.answerRematch(accept)
    override fun cancelRematch() = live.cancelRematch()
    override fun clearToast() = live.clearToast()

    override suspend fun reload() {
        if (!live.reload()) reopen()
    }

    override fun close() {
        jobs.forEach(Job::cancel)
        live.close()
    }
}

/**
 * A game against the engine on this phone, in the shape that the screen knows from live games: [BotGame] has the rules and the
 * clocks, a [ClientGame] has what the person does on the screen.
 *
 * @param base the server's copy: names, header, position. Moves and clocks come from [bot]
 */
internal class DeviceController(
    val start: BotGameStart,
    val bot: BotGame,
    private val base: GameSnapshot,
    private val time: () -> Long,
) : GameController {
    private var screen: ClientGame by mutableStateOf(
        ClientGame.open(base, joined = true, connection = RealtimeStatus.Live, now = time(), bot = true),
    )

    /** A new game made from this one is on its way. */
    var creating: BotGameView.Creating? by mutableStateOf(null)
    var createError: ApiError? by mutableStateOf(null)

    /** The engine moved while an old move was on the board. */
    var movedWhileViewing: Boolean by mutableStateOf(false)
        private set

    /** The game stood still while the app was out of sight. */
    var wasPaused: Boolean by mutableStateOf(false)
        private set

    init {
        bot.onEvent = ::happened
        bot.start()
    }

    override val game: ClientGame by derivedStateOf {
        val replaced = reduceGame(screen, GameAction.Replace(state(), GameAction.Reason.Local, time())).game
        reduceGame(replaced, GameAction.Bot(view())).game
    }

    override val now: Long get() = time()

    /** The end came on this screen, not with the server's copy. */
    val endedHere: Boolean get() = bot.game.hasEnded && base.phase != GameTurnPhase.Ended

    private fun view() = BotGameView(
        thinking = bot.isThinking,
        hint = bot.hint?.let { hint ->
            BotGameView.Hint(hint.level, hint.text, hint.arrow?.let { SquarePair(it.from.name, it.to.name) })
        },
        engineError = bot.engineFailed,
        creating = creating,
        createError = createError,
        clocksPending = bot.game.timeControl != null && bot.game.plies < 2 && !bot.game.hasEnded,
    )

    private fun state(): GameSnapshot {
        val local = bot.game
        val line = local.line
        val clocks = local.pausedSince?.let(local.clocks::stopped) ?: local.clocks
        val me = local.human
        val wait = local.canOfferAtPly
        val result = local.result
        return base.copy(
            moves = line.ucis.joinToString(" "),
            clocksMs = local.clocksMillis,
            fen = line.fen,
            turn = line.turn,
            inCheck = line.isCheck,
            clocks = GameClocks(clocks.white, clocks.black, clocks.running, clocks.at),
            firstMove = null,
            study = local.studyEndsAt?.takeIf { local.phase == LocalPhase.STUDY }?.let { StudyPhase(it) },
            drawOffer = local.drawOfferPly?.let { DrawOffer(me, it) },
            canOfferAtPly = if (me == Side.WHITE) Sides(wait, 0) else Sides(0, wait),
            players = Sides(base.players.w.copy(online = true), base.players.b.copy(online = true)),
            phase = when (local.phase) {
                LocalPhase.STUDY -> GameTurnPhase.Study
                LocalPhase.PLAYING -> GameTurnPhase.Playing
                LocalPhase.ENDED -> GameTurnPhase.Ended
            },
            // A game that was over before keeps the server's words, also those this version does not know.
            result = if (base.phase == GameTurnPhase.Ended || result == null) {
                base.result
            } else {
                GameEnd(result.winner, result.method.toModel(), result.ply, result.endedAt, me.wire.takeIf { result.method == ChessEndMethod.ABORTED })
            },
        )
    }

    private fun act(action: GameAction) {
        screen = reduceGame(game, action).game
    }

    private fun toast(code: GameToastCode, params: GameToast.Params = GameToast.Params.None) = act(GameAction.ShowToast(code, now, params))

    // The player

    override fun move(move: UciMove) {
        wasPaused = false
        createError = null
        act(GameAction.ClosePromotion(cancelled = false))
        act(GameAction.Select(null))
        act(GameAction.ClearToast)
        bot.play(move)
    }

    override fun openPromotion(move: UciMove) = act(GameAction.OpenPromotion(SquarePair(move.from.name, move.to.name)))
    override fun cancelPromotion() = act(GameAction.ClosePromotion(cancelled = true))
    override fun premove(uci: String?) = Unit
    override fun illegal(from: String, to: String) = act(GameAction.Illegal(from, to, now))
    override fun select(square: String?) = act(GameAction.Select(square))

    override fun view(ply: Int?) {
        act(GameAction.View(ply))
        if (screen.view == null) movedWhileViewing = false
    }

    override fun ready() = bot.endStudy()
    override fun abort() = bot.abort()
    override fun resign() = bot.resign()
    override fun offerDraw() = bot.offerDraw()
    override fun answerDraw(accept: Boolean) = Unit
    override fun offerRematch() = Unit
    override fun answerRematch(accept: Boolean) = Unit
    override fun cancelRematch() = Unit
    override fun clearToast() = act(GameAction.ClearToast)
    override suspend fun reload() = bot.retry()

    fun setHidden(hidden: Boolean) {
        val game = bot.game
        if (hidden && !game.hasEnded && (game.clocks.running != null || game.phase == LocalPhase.STUDY)) wasPaused = true
        bot.setHidden(hidden)
    }

    override fun close() = bot.stop()

    private fun happened(event: BotGameEvent) {
        when (event) {
            is BotGameEvent.Moved -> if (screen.view != null) {
                if (event.move.side == bot.game.human) view(null) else movedWhileViewing = true
            }
            is BotGameEvent.Illegal -> illegal(event.from.name, event.to.name)
            is BotGameEvent.TookBack -> {
                view(null)
                toast(GameToastCode.TookBack, GameToast.Params(text = event.text))
            }
            BotGameEvent.DrawOffered -> toast(GameToastCode.EngineDrawOffered)
            is BotGameEvent.DrawDeclined -> toast(GameToastCode.EngineDeclinedDraw, GameToast.Params(canOfferAtPly = event.canOfferAtPly))
            is BotGameEvent.DrawTooSoon -> toast(GameToastCode.DrawCooldown, GameToast.Params(canOfferAtPly = event.canOfferAtPly))
            is BotGameEvent.HintShown -> clearToast()
            is BotGameEvent.Ended, BotGameEvent.Reloaded -> {
                view(null)
                clearToast()
            }
        }
    }
}
