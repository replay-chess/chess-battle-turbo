package tech.playchess.replaychess.core.realtime.game

import tech.playchess.replaychess.core.chess.rules.Material
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.EndMethod
import tech.playchess.replaychess.core.data.model.FirstMove
import tech.playchess.replaychess.core.data.model.GameEnd
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.SquarePair
import tech.playchess.replaychess.core.realtime.wire.absolutePly
import tech.playchess.replaychess.core.realtime.wire.isBotGame
import tech.playchess.replaychess.core.realtime.wire.moveList
import tech.playchess.replaychess.core.realtime.wire.remaining

// What the game screen shows, derived from the game (port of packages/game-core/src/client/viewState.ts). It holds codes and
// values only; the words belong to the game screen.

/** The 55 states of the design. [key] is the web's `data-phase`. */
enum class GameScreenState(val key: String) {
    Loading("loading"),
    Waiting("waiting"),
    Study("study"),
    StudyLast5("study_last5"),
    StudyReconnect("study_reconnect"),
    Abort("abort"),
    RematchStudy("rematch_study"),
    RematchFirst("rematch_first"),
    RematchYour("rematch_your"),
    YourMove("your_move"),
    TheirMove("their_move"),
    Premove("premove"),
    PremoveCancelled("premove_cancelled"),
    Check("check"),
    Illegal("illegal"),
    Promotion("promotion"),
    Rejected("rejected"),
    LowTime("low_time"),
    Viewing("viewing"),
    DrawSent("draw_sent"),
    DrawReceived("draw_received"),
    DrawDeclined("draw_declined"),
    ResignConfirm("resign_confirm"),
    Reconnecting("reconnecting"),
    Reconnected("reconnected"),
    OpponentDisconnected("opp_disconnected"),
    OpponentReconnected("opp_reconnected"),
    Bot("bot"),
    Tournament("tournament"),
    AlreadyEnded("already_ended"),
    ServerError("server_error"),
    Spectate("spectate"),
    OverCheckmateWin("over_checkmate_win"),
    OverCheckmateLoss("over_checkmate_loss"),
    OverResignWin("over_resign_win"),
    OverResignLoss("over_resign_loss"),
    OverTimeoutWin("over_timeout_win"),
    OverTimeoutLoss("over_timeout_loss"),
    OverTimeoutInsufficient("over_timeout_insufficient"),
    OverStalemate("over_stalemate"),
    OverThreefold("over_threefold"),
    OverFifty("over_fifty"),
    OverInsufficient("over_insufficient"),
    OverAgreement("over_agreement"),
    OverAbandoned("over_abandoned"),
    OverAborted("over_aborted"),
    OverAnalysing("over_analysing"),
    OverLegend("over_legend"),
    OverTournament("over_tournament"),
    OverGuest("over_guest"),
    OverSpectator("over_spectator"),
    OverRematchSent("over_rematch_sent"),
    OverRematchReceived("over_rematch_received"),
    OverRematchDeclined("over_rematch_declined"),
    OverRematchExpired("over_rematch_expired"),
    ;

    companion object {
        /** States the design has and no game enters. */
        val unlit: Set<GameScreenState> = setOf(Tournament, OverAnalysing, OverLegend, OverTournament, OverGuest)
    }
}

data class GameViewState(
    val primary: GameScreenState,
    val modifiers: Set<Modifier>,
    val zone: Zone,
    val actions: Actions,
    val bar: OfferBar?,
    val toast: GameToast?,
    val status: Status?,
    /** The viewer's bar, below the board. White's for a spectator. */
    val me: Bar,
    val opponent: Bar,
    val countdown: Countdown?,
    /** The side whose clock runs. */
    val tick: Side?,
    val result: Result?,
    val board: Board,
    val draw: DrawButton,
) {
    enum class Modifier(val key: String) {
        Check("check"),
        Premove("premove"),
        LowTime("low_time"),
        Viewing("viewing"),
        Promotion("promotion"),
        DrawReceived("draw_received"),
        DrawSent("draw_sent"),
        Reconnecting("reconnecting"),
        OpponentDisconnected("opp_disconnected"),
        ResignConfirm("resign_confirm"),
        Restarting("restarting"),
        Frozen("frozen"),
        StudyLast5("study_last5"),
        FlashBackToLive("flash_back_to_live"),
        Outbox("outbox"),
    }

    /** The panel between the board and the moves. */
    enum class Zone(val key: String) {
        None(""),
        Loading("loading"),
        Waiting("waiting"),
        Study("study"),
        Coach("coach"),
        Viewing("viewing"),
        Reconnect("reconnect"),

        /** The opponent is away and the grace runs. */
        Disconnected("disc"),
        Abort("abort"),
        Error("error"),

        /** Opened after the end. */
        Ended("ended"),
        Spectator("spect"),
        Result("result"),
    }

    /** Which row of buttons. */
    enum class Actions(val key: String) {
        Online("online"),
        Bot("bot"),
        Abort("abort"),
        Spectator("spect"),
        Study("study"),
        Waiting("waiting"),
        Disabled("disabled"),
        Over("over"),
        None("none"),
    }

    enum class OfferBar(val key: String) { Draw("draw"), RematchIn("rematch_in"), RematchOut("rematch_out") }

    enum class BarState(val key: String) {
        Normal(""),
        Skeleton("skel"),
        Waiting("waiting"),
        Thinking("thinking"),
        Reconnecting("reconnecting"),
        Disconnected("disconnected"),
        Ready("ready"),
    }

    /** The line under a player's name. */
    enum class SubLine(val key: String) {
        YourMove("your_move"),
        YourMoveClockNotStarted("your_move_clock_not_started"),
        ClockNotStarted("clock_not_started"),
        ClockStartsAfterYourMove("clock_starts_after_your_move"),
        StudyLocked("study_locked"),
        Study("study"),
        RematchStudyLocked("rematch_study_locked"),
        RematchStudy("rematch_study"),
        PremoveQueued("premove_queued"),
        Check("check"),
        Promote("promote"),
        LowTime("low_time"),
        NotJoined("not_joined"),

        /** The friend took the seat through the link but has not connected. */
        JoinedNotConnected("joined_not_connected"),
        Disconnected("disconnected"),
        Ready("ready"),
        Thinking("thinking"),
    }

    enum class Tag(val key: String) { Won("WON"), Lost("LOST"), Draw("DRAW") }

    data class Bar(
        val side: Side,
        val state: BarState,
        val sub: SubLine?,
        /** "+N material" when this side is ahead, else 0. */
        val material: Int,
        val tag: Tag?,
        val online: Boolean,
    )

    /** The line of words at the board. */
    sealed interface Status {
        data class SelectionHint(val square: String) : Status
        data object FirstMoveNote : Status
        data class RematchYourNote(val side: Side) : Status
        data object Check : Status
        data object ChoosePiece : Status
        data class PromotionCancelled(val square: String) : Status

        val code: String
            get() = when (this) {
                is SelectionHint -> "selection_hint"
                FirstMoveNote -> "first_move_note"
                is RematchYourNote -> "rematch_your_note"
                Check -> "check"
                ChoosePiece -> "choose_piece"
                is PromotionCancelled -> "promotion_cancelled"
            }
    }

    data class Countdown(
        val kind: Kind,
        /** On the server's clock, but on the device's for [Kind.Reconnect]. */
        val endsAt: Long,
    ) {
        enum class Kind(val key: String) {
            Study("study"),
            FirstMove("first_move"),
            Reconnect("reconnect"),
            Grace("grace"),
            Rematch("rematch"),
        }
    }

    data class Result(
        val kind: Kind,
        val method: EndMethod,
        val winner: Side?,
        val ply: Int,
        /** The move number of the last ply: "move 17". */
        val moveNumber: Int,
        /** No move was played in this game: "before the first move" instead of a number. */
        val beforeFirstMove: Boolean,
        val abortedBy: Aborter?,
        val spectator: Boolean,
    ) {
        enum class Kind(val key: String) { Win("win"), Loss("loss"), Draw("draw"), Neutral("neutral") }

        enum class Aborter(val key: String) {
            You("you"),
            Opponent("opponent"),
            Timeout("timeout"),

            /** "Opponent didn't join" in a game from the queue. */
            NoShow("no_show"),

            /** The friend took the seat and never connected. */
            Stale("stale"),
        }
    }

    data class Ghost(val squares: SquarePair, val kind: Kind) {
        enum class Kind(val key: String) { Outbox("outbox"), Premove("premove") }
    }

    /** A sign on a king after the end. */
    data class Badge(val square: String, val kind: Kind) {
        enum class Kind(val key: String) { Mate("mate"), Win("win"), Flag("flag"), Draw("draw") }
    }

    data class Board(
        /** The viewed position while the viewer looks through the moves. */
        val fen: String,
        val orientation: Side,
        val lastMove: SquarePair?,
        val checkSquare: String?,
        val dimmed: Boolean,
        val ghost: Ghost?,
        val badges: List<Badge>,
        val input: Input,
    ) {
        /** What a drag does now. */
        enum class Input(val key: String) { Move("move"), Premove("premove"), None("none") }
    }

    data class DrawButton(val sent: Boolean, val disabled: Boolean)
}

/** How far a server restart is. The board and the panel read the same value. */
enum class RestartStage(val key: String) {
    None("none"),

    /** The time is known and the game still runs. */
    Announced("announced"),

    /** The clocks stand still: nothing may count down or say "Keep playing". */
    Paused("paused"),
}

fun ClientGame.restartStage(serverNow: Long): RestartStage {
    val frozen = state.frozen != null
    return when {
        restartingAt == null -> if (frozen) RestartStage.Paused else RestartStage.None
        isConnectionDown || frozen || restartingAt <= serverNow -> RestartStage.Paused
        else -> RestartStage.Announced
    }
}

/** "move 17": the move number of an absolute ply. */
fun moveNumberOf(absolutePly: Int): Int = (maxOf(1, absolutePly) - 1) / 2 + 1

/** [serverNow] is the time on the server's clock. */
fun ClientGame.viewState(serverNow: Long): GameViewState = GameViewBuilder(this, serverNow).build()

private class GameViewBuilder(private val g: ClientGame, private val now: Long) {
    private val s: GameSnapshot = g.state
    private val isPlayer = g.side != null

    /** A spectator looks from White's side. */
    private val me: Side = g.side ?: Side.WHITE
    private val other: Side = me.opposite
    private val opponent = s.players[other]
    private val drawOffer = s.drawOffer
    private val rematch = s.rematch
    private val moves = s.moveList
    private val isBot = s.isBotGame
    private val isDown = g.isConnectionDown
    private val toastCode = g.toast?.code
    private val myTurn = isPlayer && when (s.phase) {
        GameTurnPhase.FirstMove -> s.firstMove?.side == me
        GameTurnPhase.Playing -> s.turn == me
        else -> false
    }

    /** A restart holds the game: both players see that, never an opponent who left. */
    private val isHeld = isPlayer && !isBot && s.phase == GameTurnPhase.Playing && s.frozen != null
    private val studyLeft = s.study?.let { it.endsAt - now } ?: Long.MAX_VALUE
    private val lowTime = isPlayer && s.phase == GameTurnPhase.Playing && s.clocks.run == me && s.tc != null &&
        s.clocks.remaining(me, now) < GameTiming.LOW_TIME

    private val primary = primary()
    private val zone = zone()
    private val bar = offerBar()

    fun build() = GameViewState(
        primary = primary,
        modifiers = modifiers(),
        zone = zone,
        actions = actions(),
        bar = bar,
        toast = toast(),
        status = status(),
        me = playerBar(me),
        opponent = playerBar(other),
        countdown = countdown(),
        tick = if (s.phase == GameTurnPhase.Playing) s.clocks.run else null,
        result = s.result?.takeIf { s.phase == GameTurnPhase.Ended }?.let(::result),
        board = board(),
        draw = GameViewState.DrawButton(
            sent = drawOffer?.by == me,
            disabled = !isPlayer || s.phase != GameTurnPhase.Playing || drawOffer?.by == me ||
                s.absolutePly < s.canOfferAtPly[me] || (isBot && moves.size < 2),
        ),
    )

    private fun modifiers(): Set<GameViewState.Modifier> = buildSet {
        fun put(modifier: GameViewState.Modifier, on: Boolean) {
            if (on) add(modifier)
        }
        put(GameViewState.Modifier.Check, s.inCheck && s.phase != GameTurnPhase.Ended)
        put(GameViewState.Modifier.Premove, g.premove != null)
        put(GameViewState.Modifier.Viewing, g.view != null)
        put(GameViewState.Modifier.FlashBackToLive, g.flashBackToLive)
        put(GameViewState.Modifier.Promotion, g.promotion != null)
        put(GameViewState.Modifier.ResignConfirm, g.resignOpen)
        put(GameViewState.Modifier.Reconnecting, isDown)
        put(GameViewState.Modifier.Outbox, g.outbox != null)
        put(GameViewState.Modifier.Restarting, g.restartingAt != null)
        put(GameViewState.Modifier.Frozen, s.frozen != null)
        put(GameViewState.Modifier.DrawSent, isPlayer && drawOffer?.by == me)
        put(GameViewState.Modifier.DrawReceived, isPlayer && drawOffer?.by == other)
        put(
            GameViewState.Modifier.OpponentDisconnected,
            isPlayer && s.phase == GameTurnPhase.Playing && !opponent.online && !isHeld,
        )
        put(GameViewState.Modifier.LowTime, lowTime)
        put(GameViewState.Modifier.StudyLast5, s.phase == GameTurnPhase.Study && studyLeft <= GameTiming.STUDY_LAST)
    }

    private fun primary(): GameScreenState = when {
        !g.joined -> GameScreenState.Loading
        !isPlayer -> if (s.phase == GameTurnPhase.Ended) GameScreenState.OverSpectator else GameScreenState.Spectate
        g.serverError -> GameScreenState.ServerError
        s.phase == GameTurnPhase.Ended -> over()
        s.phase == GameTurnPhase.Waiting -> GameScreenState.Waiting
        isDown -> if (s.phase == GameTurnPhase.Study) GameScreenState.StudyReconnect else GameScreenState.Reconnecting
        isHeld -> GameScreenState.Reconnecting
        s.phase == GameTurnPhase.Study -> when {
            s.rematchOf != null -> GameScreenState.RematchStudy
            studyLeft <= GameTiming.STUDY_LAST -> GameScreenState.StudyLast5
            else -> GameScreenState.Study
        }
        s.phase == GameTurnPhase.FirstMove -> firstMove()
        else -> playing()
    }

    private fun over(): GameScreenState {
        val result = s.result
        return when {
            g.alreadyEnded -> GameScreenState.AlreadyEnded
            toastCode == GameToastCode.RematchDeclined -> GameScreenState.OverRematchDeclined
            toastCode == GameToastCode.RematchExpired -> GameScreenState.OverRematchExpired
            rematch != null ->
                if (rematch.by == me) GameScreenState.OverRematchSent else GameScreenState.OverRematchReceived
            result == null -> GameScreenState.AlreadyEnded
            else -> overBy(result.method, won = result.winner == me)
        }
    }

    private fun overBy(method: EndMethod, won: Boolean): GameScreenState = when (method) {
        EndMethod.Checkmate -> if (won) GameScreenState.OverCheckmateWin else GameScreenState.OverCheckmateLoss
        EndMethod.Resignation -> if (won) GameScreenState.OverResignWin else GameScreenState.OverResignLoss
        EndMethod.Timeout -> if (won) GameScreenState.OverTimeoutWin else GameScreenState.OverTimeoutLoss
        EndMethod.TimeoutVsInsufficient -> GameScreenState.OverTimeoutInsufficient
        EndMethod.Stalemate -> GameScreenState.OverStalemate
        EndMethod.Threefold -> GameScreenState.OverThreefold
        EndMethod.FiftyMove -> GameScreenState.OverFifty
        EndMethod.InsufficientMaterial -> GameScreenState.OverInsufficient
        EndMethod.Agreement -> GameScreenState.OverAgreement
        EndMethod.Abandoned -> GameScreenState.OverAbandoned
        EndMethod.Aborted -> GameScreenState.OverAborted
        // A way to end that is newer than this app: the card says only that the game is over.
        EndMethod.Unknown -> GameScreenState.AlreadyEnded
    }

    private fun firstMove(): GameScreenState {
        val mine = s.firstMove?.side == me
        return when {
            s.rematchOf != null -> when {
                !mine -> GameScreenState.RematchFirst
                moves.isNotEmpty() -> GameScreenState.RematchYour
                else -> GameScreenState.Abort
            }
            g.promotion != null -> GameScreenState.Promotion
            toastCode == GameToastCode.Illegal -> GameScreenState.Illegal
            toastCode == GameToastCode.Rejected -> GameScreenState.Rejected
            else -> if (mine) GameScreenState.Abort else GameScreenState.TheirMove
        }
    }

    private fun playing(): GameScreenState = when {
        g.promotion != null -> GameScreenState.Promotion
        g.resignOpen -> GameScreenState.ResignConfirm
        toastCode == GameToastCode.Illegal -> GameScreenState.Illegal
        toastCode == GameToastCode.Rejected -> GameScreenState.Rejected
        toastCode == GameToastCode.PremoveCancelled -> GameScreenState.PremoveCancelled
        g.premove != null -> GameScreenState.Premove
        drawOffer != null -> if (drawOffer.by == me) GameScreenState.DrawSent else GameScreenState.DrawReceived
        toastCode == GameToastCode.DrawDeclined -> GameScreenState.DrawDeclined
        toastCode == GameToastCode.Reconnected -> GameScreenState.Reconnected
        !isBot && !opponent.online -> GameScreenState.OpponentDisconnected
        toastCode == GameToastCode.OpponentReconnected -> GameScreenState.OpponentReconnected
        g.view != null -> GameScreenState.Viewing
        isBot -> GameScreenState.Bot
        myTurn && s.inCheck -> GameScreenState.Check
        lowTime -> GameScreenState.LowTime
        else -> if (myTurn) GameScreenState.YourMove else GameScreenState.TheirMove
    }

    private fun zone(): GameViewState.Zone = when {
        primary == GameScreenState.Loading -> GameViewState.Zone.Loading
        primary == GameScreenState.AlreadyEnded -> GameViewState.Zone.Ended
        s.phase == GameTurnPhase.Ended -> GameViewState.Zone.Result
        g.serverError -> GameViewState.Zone.Error
        (isDown && s.phase != GameTurnPhase.Study) || isHeld -> GameViewState.Zone.Reconnect
        isPlayer && s.phase == GameTurnPhase.Playing && !isBot && !opponent.online && opponent.graceEndsAt != null ->
            GameViewState.Zone.Disconnected
        g.view != null -> GameViewState.Zone.Viewing
        s.phase == GameTurnPhase.Waiting -> GameViewState.Zone.Waiting
        s.phase == GameTurnPhase.Study -> GameViewState.Zone.Study
        s.phase == GameTurnPhase.FirstMove -> GameViewState.Zone.Abort
        !isPlayer -> GameViewState.Zone.Spectator
        isBot -> GameViewState.Zone.Coach
        else -> GameViewState.Zone.None
    }

    private fun actions(): GameViewState.Actions = when {
        primary == GameScreenState.Loading -> GameViewState.Actions.Disabled
        primary == GameScreenState.AlreadyEnded -> GameViewState.Actions.None
        s.phase == GameTurnPhase.Ended -> GameViewState.Actions.Over
        !isPlayer -> GameViewState.Actions.Spectator
        s.phase == GameTurnPhase.Waiting -> GameViewState.Actions.Waiting
        s.phase == GameTurnPhase.Study -> GameViewState.Actions.Study
        s.phase == GameTurnPhase.FirstMove ->
            if (s.firstMove?.side == me) GameViewState.Actions.Abort else GameViewState.Actions.Disabled
        isBot -> GameViewState.Actions.Bot
        else -> GameViewState.Actions.Online
    }

    private fun offerBar(): GameViewState.OfferBar? = when {
        !isPlayer -> null
        s.phase == GameTurnPhase.Playing && drawOffer?.by == other -> GameViewState.OfferBar.Draw
        s.phase == GameTurnPhase.Ended && rematch != null ->
            if (rematch.by == me) GameViewState.OfferBar.RematchOut else GameViewState.OfferBar.RematchIn
        else -> null
    }

    private fun toast(): GameToast? {
        if (primary == GameScreenState.StudyReconnect) return GameToast(GameToastCode.StudyReconnect, at = 0)
        // "martin_k accepted. Colours swapped: you play Black." stays through the opening of the rematch, for the player who
        // offered it. The pair-cap note waits until it is gone.
        val opening = primary == GameScreenState.RematchStudy ||
            (isPlayer && s.phase == GameTurnPhase.FirstMove && s.rematchOf != null && moves.isEmpty() && !isDown)
        val free = toastCode == null || toastCode == GameToastCode.PairCap
        return if (opening && free && !g.acceptedRematch) {
            GameToast(GameToastCode.RematchAccepted, at = 0, params = GameToast.Params(side = me))
        } else {
            g.toast
        }
    }

    private fun status(): GameViewState.Status? = when {
        g.promotion != null -> GameViewState.Status.ChoosePiece
        g.promotionCancelled != null -> GameViewState.Status.PromotionCancelled(g.promotionCancelled)
        myTurn && s.inCheck && s.phase == GameTurnPhase.Playing -> GameViewState.Status.Check
        g.selected != null && myTurn && s.phase == GameTurnPhase.Playing -> GameViewState.Status.SelectionHint(g.selected)
        s.phase == GameTurnPhase.FirstMove && isPlayer ->
            if (primary == GameScreenState.RematchYour) {
                GameViewState.Status.RematchYourNote(me)
            } else {
                GameViewState.Status.FirstMoveNote
            }
        else -> null
    }

    private fun countdown(): GameViewState.Countdown? {
        val grace = opponent.graceEndsAt
        val study = s.study
        val firstMove = s.firstMove
        return when {
            s.phase == GameTurnPhase.Study && study != null ->
                GameViewState.Countdown(GameViewState.Countdown.Kind.Study, study.endsAt)
            s.phase == GameTurnPhase.FirstMove && firstMove != null ->
                GameViewState.Countdown(GameViewState.Countdown.Kind.FirstMove, firstMove.deadlineAt)
            zone == GameViewState.Zone.Reconnect && g.disconnectedAt != null && g.restartingAt == null && !isHeld ->
                GameViewState.Countdown(GameViewState.Countdown.Kind.Reconnect, g.disconnectedAt + GameTiming.GRACE)
            zone == GameViewState.Zone.Disconnected && grace != null ->
                GameViewState.Countdown(GameViewState.Countdown.Kind.Grace, grace)
            bar == GameViewState.OfferBar.RematchIn && rematch != null ->
                GameViewState.Countdown(GameViewState.Countdown.Kind.Rematch, rematch.expiresAt)
            else -> null
        }
    }

    private fun result(r: GameEnd) = GameViewState.Result(
        kind = when {
            !isPlayer || r.method == EndMethod.Aborted -> GameViewState.Result.Kind.Neutral
            r.winner == null -> GameViewState.Result.Kind.Draw
            r.winner == me -> GameViewState.Result.Kind.Win
            else -> GameViewState.Result.Kind.Loss
        },
        method = r.method,
        winner = r.winner,
        ply = r.ply,
        moveNumber = moveNumberOf(r.ply),
        beforeFirstMove = r.ply <= s.startPly,
        abortedBy = r.abortedBy?.takeIf { r.method == EndMethod.Aborted }?.let(::aborter),
        spectator = !isPlayer,
    )

    private fun aborter(by: String): GameViewState.Result.Aborter = when (by) {
        "stale" -> GameViewState.Result.Aborter.Stale
        "timeout" -> GameViewState.Result.Aborter.Timeout
        "no_show" -> GameViewState.Result.Aborter.NoShow
        me.wire -> GameViewState.Result.Aborter.You
        else -> GameViewState.Result.Aborter.Opponent
    }

    private val material = Material.of(s.fen)

    private fun playerBar(side: Side): GameViewState.Bar {
        val (state, sub) = barWords(side, mine = isPlayer && side == me)
        val r = s.result
        return GameViewState.Bar(
            side = side,
            state = state,
            sub = sub,
            material = if (material.ahead == side) material.difference else 0,
            tag = when {
                s.phase != GameTurnPhase.Ended || r == null || r.method == EndMethod.Aborted -> null
                r.winner == null -> GameViewState.Tag.Draw
                else -> if (r.winner == side) GameViewState.Tag.Won else GameViewState.Tag.Lost
            },
            online = s.players[side].online,
        )
    }

    private fun barWords(side: Side, mine: Boolean): Pair<GameViewState.BarState, GameViewState.SubLine?> {
        val player = s.players[side]
        return when {
            primary == GameScreenState.Loading -> GameViewState.BarState.Skeleton to null
            s.phase == GameTurnPhase.Waiting && !player.online && !mine ->
                GameViewState.BarState.Waiting to if (player.ref != null && s.staleAt != null) {
                    GameViewState.SubLine.JoinedNotConnected
                } else {
                    GameViewState.SubLine.NotJoined
                }
            mine && isDown -> GameViewState.BarState.Reconnecting to null
            !mine && isHeld && !player.online -> GameViewState.BarState.Reconnecting to null
            !mine && s.phase == GameTurnPhase.Playing && !player.online ->
                GameViewState.BarState.Disconnected to GameViewState.SubLine.Disconnected
            s.phase == GameTurnPhase.Study -> if (player.ready == true) {
                GameViewState.BarState.Ready to GameViewState.SubLine.Ready
            } else {
                GameViewState.BarState.Normal to studySub(mine)
            }
            s.phase == GameTurnPhase.FirstMove -> firstMoveWords(s.firstMove?.side == side, mine)
            s.phase == GameTurnPhase.Playing -> playingWords(s.turn == side, mine)
            else -> GameViewState.BarState.Normal to null
        }
    }

    private fun studySub(mine: Boolean): GameViewState.SubLine = when {
        s.rematchOf != null -> if (mine) GameViewState.SubLine.RematchStudyLocked else GameViewState.SubLine.RematchStudy
        else -> if (mine) GameViewState.SubLine.StudyLocked else GameViewState.SubLine.Study
    }

    private fun firstMoveWords(toMove: Boolean, mine: Boolean) = when {
        mine -> GameViewState.BarState.Normal to if (toMove) {
            GameViewState.SubLine.YourMoveClockNotStarted
        } else {
            GameViewState.SubLine.ClockNotStarted
        }
        toMove -> GameViewState.BarState.Thinking to null
        else -> GameViewState.BarState.Normal to if (moves.isNotEmpty()) {
            GameViewState.SubLine.ClockStartsAfterYourMove
        } else {
            GameViewState.SubLine.ClockNotStarted
        }
    }

    private fun playingWords(toMove: Boolean, mine: Boolean): Pair<GameViewState.BarState, GameViewState.SubLine?> {
        if (!mine) {
            val thinks = toMove && (!isBot || g.bot?.thinking == true)
            return (if (thinks) GameViewState.BarState.Thinking else GameViewState.BarState.Normal) to null
        }
        val sub = when {
            g.premove != null -> GameViewState.SubLine.PremoveQueued
            toMove && s.inCheck -> GameViewState.SubLine.Check
            g.promotion != null -> GameViewState.SubLine.Promote
            toMove && lowTime -> GameViewState.SubLine.LowTime
            toMove -> GameViewState.SubLine.YourMove
            else -> null
        }
        return GameViewState.BarState.Normal to sub
    }

    private fun board(): GameViewState.Board {
        val shown = g.view?.let { it - s.startPly } ?: moves.size
        return GameViewState.Board(
            fen = if (g.view != null) GameRules.fenAt(s, shown) else s.fen,
            orientation = me,
            lastMove = moves.getOrNull(shown - 1)?.let(GameRules::squares),
            checkSquare = if (g.view == null && s.inCheck) GameRules.kingSquare(s.fen, s.turn) else null,
            dimmed = s.phase == GameTurnPhase.Waiting,
            ghost = ghost(),
            badges = badges(),
            input = input(),
        )
    }

    private fun ghost(): GameViewState.Ghost? {
        val outbox = g.outbox?.let { GameRules.squares(it.uci) }
        return when {
            outbox != null -> GameViewState.Ghost(outbox, GameViewState.Ghost.Kind.Outbox)
            g.premove != null ->
                GameViewState.Ghost(SquarePair(g.premove.from, g.premove.to), GameViewState.Ghost.Kind.Premove)
            else -> null
        }
    }

    private fun badges(): List<GameViewState.Badge> {
        val r = s.result
        if (s.phase != GameTurnPhase.Ended || r == null || g.view != null) return emptyList()
        val winner = r.winner
        fun on(side: Side, kind: GameViewState.Badge.Kind) =
            GameRules.kingSquare(s.fen, side)?.let { GameViewState.Badge(it, kind) }
        return when {
            winner != null && r.method == EndMethod.Checkmate -> listOfNotNull(
                on(winner.opposite, GameViewState.Badge.Kind.Mate),
                on(winner, GameViewState.Badge.Kind.Win),
            )
            winner != null && r.method == EndMethod.Resignation ->
                listOfNotNull(on(winner.opposite, GameViewState.Badge.Kind.Flag))
            winner == null && r.method != EndMethod.Aborted ->
                listOfNotNull(on(Side.WHITE, GameViewState.Badge.Kind.Draw), on(Side.BLACK, GameViewState.Badge.Kind.Draw))
            else -> emptyList()
        }
    }

    private fun input(): GameViewState.Board.Input = when {
        // Not while the engine thinks or after it failed.
        isBot && g.bot != null && (g.bot.thinking || g.bot.engineError) -> GameViewState.Board.Input.None
        !isPlayer || !g.joined || g.view != null || s.frozen != null || g.pending != null -> GameViewState.Board.Input.None
        myTurn -> GameViewState.Board.Input.Move
        s.phase == GameTurnPhase.Playing && !isBot -> GameViewState.Board.Input.Premove
        else -> GameViewState.Board.Input.None
    }
}
