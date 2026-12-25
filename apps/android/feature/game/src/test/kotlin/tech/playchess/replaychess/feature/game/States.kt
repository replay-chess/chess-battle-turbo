package tech.playchess.replaychess.feature.game

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.model.DrawOffer
import tech.playchess.replaychess.core.data.model.EndMethod
import tech.playchess.replaychess.core.data.model.FirstMove
import tech.playchess.replaychess.core.data.model.GameClocks
import tech.playchess.replaychess.core.data.model.GameEnd
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.RematchOffer
import tech.playchess.replaychess.core.data.model.SquarePair
import tech.playchess.replaychess.core.data.model.StudyPhase
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.game.BotGameView
import tech.playchess.replaychess.core.realtime.game.ClientGame
import tech.playchess.replaychess.core.realtime.game.GameAction
import tech.playchess.replaychess.core.realtime.game.GameScreenState
import tech.playchess.replaychess.core.realtime.game.GameToast
import tech.playchess.replaychess.core.realtime.game.GameToastCode
import tech.playchess.replaychess.core.realtime.game.Premove
import tech.playchess.replaychess.core.realtime.game.QueuedMove
import tech.playchess.replaychess.core.realtime.game.reduceGame
import tech.playchess.replaychess.feature.game.model.GameController
import tech.playchess.replaychess.feature.game.model.GameStage

// One game for every state that the screen has.

private val OPENING = "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6 b5a4 g8f6 e1g1 f8e7 f1e1 b7b5 a4b3 d7d6".split(" ")
private const val PROMOTION_FEN = "4k3/P7/8/8/8/8/7p/4K3 w - - 0 40"
private val MATE = "e2e4 e7e5 d1h5 b8c6 f1c4 g8f6 h5f7".split(" ")

private fun GameSnapshot.ended(method: EndMethod, winner: Side?, by: String? = null) = copy(
    phase = GameTurnPhase.Ended,
    clocks = clocks.copy(run = null),
    result = GameEnd(winner, method, startPly + moves.split(" ").count(String::isNotEmpty), NOW - 1_000, by),
)

/** Null for a state that no game enters. */
internal fun gameIn(state: GameScreenState): ClientGame? {
    val mine = liveState(OPENING)
    val theirs = liveState(OPENING + "c2c3")
    val fresh = liveState(phase = GameTurnPhase.FirstMove).copy(firstMove = FirstMove(Side.WHITE, NOW + 21_000))
    val study = liveState(phase = GameTurnPhase.Study).copy(study = StudyPhase(NOW + 14_000))
    fun over(method: EndMethod, winner: Side?, by: String? = null) = clientGame(mine.ended(method, winner, by)).copy(sawEnd = true)
    fun toast(code: GameToastCode, params: GameToast.Params = GameToast.Params.None) = GameToast(code, NOW, params)
    val rematchOf = "c00000000000000000000000"
    return when (state) {
        GameScreenState.Loading -> clientGame(mine).copy(joined = false)
        GameScreenState.Waiting -> clientGame(liveState(phase = GameTurnPhase.Waiting).let { it.copy(players = it.players.copy(b = it.players.b.copy(online = false))) })
        GameScreenState.Study -> clientGame(study)
        GameScreenState.StudyLast5 -> clientGame(study.copy(study = StudyPhase(NOW + 4_000)))
        GameScreenState.StudyReconnect -> clientGame(study).copy(connection = RealtimeStatus.Reconnecting, disconnectedAt = NOW - 2_000)
        GameScreenState.Abort -> clientGame(fresh)
        GameScreenState.RematchStudy -> clientGame(study.copy(rematchOf = rematchOf))
        GameScreenState.RematchFirst -> clientGame(liveState(phase = GameTurnPhase.FirstMove, me = Side.BLACK).copy(firstMove = FirstMove(Side.WHITE, NOW + 21_000), rematchOf = rematchOf))
        GameScreenState.RematchYour ->
            clientGame(liveState(listOf("e2e4"), GameTurnPhase.FirstMove, Side.BLACK).copy(firstMove = FirstMove(Side.BLACK, NOW + 21_000), rematchOf = rematchOf))
        GameScreenState.YourMove -> clientGame(mine).copy(selected = "f3")
        GameScreenState.TheirMove -> clientGame(theirs)
        GameScreenState.Premove -> clientGame(theirs).copy(premove = Premove("d2d4", "d2", "d4"), toast = toast(GameToastCode.PremoveSet, GameToast.Params(uci = "d2d4")))
        GameScreenState.PremoveCancelled -> clientGame(mine).copy(toast = toast(GameToastCode.PremoveCancelled))
        GameScreenState.Check -> clientGame(liveState("e2e4 e7e5 f2f4 d8h4".split(" ")))
        GameScreenState.Illegal -> clientGame(mine).copy(toast = toast(GameToastCode.Illegal))
        GameScreenState.Promotion -> clientGame(liveState(startFen = PROMOTION_FEN)).copy(promotion = SquarePair("a7", "a8"))
        GameScreenState.Rejected -> clientGame(mine).copy(toast = toast(GameToastCode.Rejected))
        GameScreenState.LowTime -> clientGame(mine.copy(clocks = GameClocks(8_400, 32_000, Side.WHITE, NOW)))
        GameScreenState.Viewing -> clientGame(mine).copy(view = 7)
        GameScreenState.DrawSent -> clientGame(mine.copy(drawOffer = DrawOffer(Side.WHITE, 14)))
        GameScreenState.DrawReceived -> clientGame(mine.copy(drawOffer = DrawOffer(Side.BLACK, 14)))
        GameScreenState.DrawDeclined -> clientGame(mine).copy(toast = toast(GameToastCode.DrawDeclined, GameToast.Params(canOfferAtPly = 18)))
        GameScreenState.ResignConfirm -> clientGame(mine).copy(resignOpen = true)
        GameScreenState.Reconnecting ->
            clientGame(mine).copy(connection = RealtimeStatus.Reconnecting, disconnectedAt = NOW - 6_000, outbox = QueuedMove("m1", "c2c3", 14, "c3"))
        GameScreenState.Reconnected -> clientGame(theirs).copy(toast = toast(GameToastCode.Reconnected, GameToast.Params(san = "c3")))
        GameScreenState.OpponentDisconnected ->
            clientGame(theirs.copy(players = theirs.players.copy(b = theirs.players.b.copy(online = false, graceEndsAt = NOW + 24_000))))
        GameScreenState.OpponentReconnected -> clientGame(theirs).copy(toast = toast(GameToastCode.OpponentReconnected))
        GameScreenState.Bot -> clientGame(mine.copy(mode = GameMode.Bot), bot = true).copy(bot = BotGameView(thinking = false))
        GameScreenState.AlreadyEnded -> clientGame(mine.ended(EndMethod.Resignation, Side.WHITE)).copy(alreadyEnded = true)
        GameScreenState.ServerError -> clientGame(mine).copy(serverError = true)
        GameScreenState.Spectate -> clientGame(liveState(OPENING, me = null).copy(spectators = 3))
        GameScreenState.OverCheckmateWin -> clientGame(liveState(MATE).ended(EndMethod.Checkmate, Side.WHITE)).copy(sawEnd = true)
        GameScreenState.OverCheckmateLoss -> clientGame(liveState(MATE, me = Side.BLACK).ended(EndMethod.Checkmate, Side.WHITE)).copy(sawEnd = true)
        GameScreenState.OverResignWin -> over(EndMethod.Resignation, Side.WHITE)
        GameScreenState.OverResignLoss -> over(EndMethod.Resignation, Side.BLACK)
        GameScreenState.OverTimeoutWin -> over(EndMethod.Timeout, Side.WHITE)
        GameScreenState.OverTimeoutLoss -> over(EndMethod.Timeout, Side.BLACK)
        GameScreenState.OverTimeoutInsufficient -> over(EndMethod.TimeoutVsInsufficient, null)
        GameScreenState.OverStalemate -> over(EndMethod.Stalemate, null)
        GameScreenState.OverThreefold -> over(EndMethod.Threefold, null)
        GameScreenState.OverFifty -> over(EndMethod.FiftyMove, null)
        GameScreenState.OverInsufficient -> over(EndMethod.InsufficientMaterial, null)
        GameScreenState.OverAgreement -> over(EndMethod.Agreement, null)
        GameScreenState.OverAbandoned -> over(EndMethod.Abandoned, Side.WHITE)
        GameScreenState.OverAborted -> clientGame(liveState().ended(EndMethod.Aborted, null, "timeout")).copy(sawEnd = true)
        GameScreenState.OverSpectator -> clientGame(liveState(MATE, me = null).ended(EndMethod.Checkmate, Side.WHITE)).copy(sawEnd = true)
        GameScreenState.OverRematchSent -> over(EndMethod.Agreement, null).let { it.copy(state = it.state.copy(rematch = RematchOffer(Side.WHITE, NOW + 28_000))) }
        GameScreenState.OverRematchReceived -> over(EndMethod.Agreement, null).let { it.copy(state = it.state.copy(rematch = RematchOffer(Side.BLACK, NOW + 28_000))) }
        GameScreenState.OverRematchDeclined -> over(EndMethod.Agreement, null).copy(toast = toast(GameToastCode.RematchDeclined))
        GameScreenState.OverRematchExpired -> over(EndMethod.Agreement, null).copy(toast = toast(GameToastCode.RematchExpired))
        GameScreenState.Tournament,
        GameScreenState.OverAnalysing,
        GameScreenState.OverLegend,
        GameScreenState.OverTournament,
        GameScreenState.OverGuest,
        -> null
    }
}

/** A game that stands still, and remembers what the person asked for. */
internal class StillController(first: ClientGame, override val now: Long = NOW) : GameController {
    override var game: ClientGame by mutableStateOf(first)
    val calls = mutableListOf<String>()

    private fun act(action: GameAction) {
        game = reduceGame(game, action).game
    }

    override fun move(move: UciMove) {
        calls += "move ${move.uci}"
    }
    override fun openPromotion(move: UciMove) = act(GameAction.OpenPromotion(SquarePair(move.from.name, move.to.name)))
    override fun cancelPromotion() = act(GameAction.ClosePromotion(cancelled = true))
    override fun premove(uci: String?) = act(if (uci == null) GameAction.ClearPremove(false, now) else GameAction.SetPremove(uci, now))
    override fun illegal(from: String, to: String) = act(GameAction.Illegal(from, to, now))
    override fun select(square: String?) = act(GameAction.Select(square))
    override fun view(ply: Int?) = act(GameAction.View(ply))
    override fun ready() {
        calls += "ready"
    }
    override fun abort() {
        calls += "abort"
    }
    override fun resign() {
        calls += "resign"
    }
    override fun offerDraw() {
        calls += "draw"
    }
    override fun answerDraw(accept: Boolean) {
        calls += "draw $accept"
    }
    override fun offerRematch() {
        calls += "rematch"
    }
    override fun answerRematch(accept: Boolean) {
        calls += "rematch $accept"
    }
    override fun cancelRematch() {
        calls += "rematch cancel"
    }
    override fun clearToast() = act(GameAction.ClearToast)
    override suspend fun reload() {
        calls += "reload"
    }
    override fun close() {
        calls += "close"
    }
}

/** A live game on the screen without a server. */
internal fun World.stage(controller: GameController, scope: CoroutineScope): GameStage = GameStage(
    ref = controller.game.state.ref,
    live = null,
    device = null,
    controller = controller,
    isOnServer = true,
    legend = null,
    positionSlug = null,
    oldRatings = null,
    services = services,
    scope = scope,
)

