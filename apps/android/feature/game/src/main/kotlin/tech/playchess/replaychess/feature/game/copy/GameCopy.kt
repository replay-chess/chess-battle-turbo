package tech.playchess.replaychess.feature.game.copy

import tech.playchess.replaychess.core.board.game.RcPlayerNote
import tech.playchess.replaychess.core.board.game.RcResultOutcome
import tech.playchess.replaychess.core.chess.game.MoveText
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.Descriptions
import tech.playchess.replaychess.core.chess.rules.Fen
import tech.playchess.replaychess.core.chess.rules.FenException
import tech.playchess.replaychess.core.chess.rules.PieceKind
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.EndMethod
import tech.playchess.replaychess.core.data.model.GameMode
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.LegendGame
import tech.playchess.replaychess.core.data.model.Sides
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.realtime.game.GameToast
import tech.playchess.replaychess.core.realtime.game.GameToastCode
import tech.playchess.replaychess.core.realtime.game.GameViewState
import tech.playchess.replaychess.core.realtime.wire.absolutePly
import tech.playchess.replaychess.core.realtime.wire.isBotGame
import tech.playchess.replaychess.core.realtime.wire.viewerSide
import kotlin.math.abs

// Every sentence of the game screen (docs/native/analysis/03 sections 13 and 14, 10 B.5 to B.10). `GameViewState` holds codes
// and numbers; this file turns them into words. Buttons are Title Case, sentences are sentence case.

/** Who sits where, seen from this phone. A spectator sits behind White. */
internal data class Seats(val me: Side, val isSpectator: Boolean, val isBot: Boolean, val names: Sides<String>) {
    val opponentSide: Side get() = me.opposite
    val opponent: String get() = names[opponentSide]

    companion object {
        /** [playsAs]: in a legend's game the opponent has the name of the player whose moves the engine makes. */
        fun of(state: GameSnapshot, playsAs: PlaysAs? = null): Seats {
            val side = state.viewerSide
            val me = side ?: Side.WHITE
            val names = Sides(state.players.w.displayName, state.players.b.displayName)
            return Seats(
                me = me,
                isSpectator = side == null,
                isBot = state.isBotGame,
                names = when {
                    playsAs == null || side == null -> names
                    me == Side.WHITE -> names.copy(b = playsAs.opponent)
                    else -> names.copy(w = playsAs.opponent)
                },
            )
        }
    }
}

/**
 * Who the two sides stand for in a legend's game: the member with the hero's side plays as the hero, the engine as the other
 * one. After a rematch it is the other way round.
 */
internal data class PlaysAs(val me: String, val opponent: String) {
    companion object {
        fun of(legend: LegendGame, side: Side): PlaysAs =
            if (side == legend.heroSide) PlaysAs(legend.heroName, legend.opponentName) else PlaysAs(legend.opponentName, legend.heroName)
    }
}

/** The words of an end. */
internal data class ResultText(val outcome: RcResultOutcome, val title: String, val method: String) {
    /** The word above the title, for TalkBack. */
    val heading: String
        get() = when (outcome) {
            RcResultOutcome.Victory -> "Victory"
            RcResultOutcome.Defeat -> "Defeat"
            RcResultOutcome.Draw -> "Draw"
            RcResultOutcome.Cancelled -> "Cancelled"
            RcResultOutcome.Watched, RcResultOutcome.Neutral -> "Result"
        }
}

internal object GameCopy {
    const val LOCKED = "Moves are locked during the study phase"
    const val CHALLENGE_FAILED = "Couldn’t create the challenge. Try again."

    /** Rated games that two people can play with each other on one day. */
    private const val PAIR_RATED_CAP = 3

    // Header

    fun title(state: GameSnapshot): String {
        if (state.viewerSide != null) return state.header.right
        val speed = if (state.timeClass == TimeClass.Untimed || state.timeClass == TimeClass.Unknown) "" else "${speedName(state.timeClass)} "
        return "Watching · $speed${state.tc?.label ?: "untimed"}"
    }

    /** The headline of a game that lives on this phone only. */
    fun botTitle(name: String): String = "vs $name · unrated"

    fun speedName(speed: TimeClass): String = speed.name

    // Player bars

    /** [isNarrow]: there is no room for the longest ones. */
    fun note(bar: GameViewState.Bar, showsMaterial: Boolean, isNarrow: Boolean = false): RcPlayerNote? {
        val material = if (showsMaterial && bar.material > 0) "+${bar.material} material" else null
        when (bar.state) {
            GameViewState.BarState.Skeleton -> return null
            GameViewState.BarState.Thinking -> return RcPlayerNote("Thinking", pulses = true)
            GameViewState.BarState.Waiting -> {
                val isJoined = bar.sub == GameViewState.SubLine.JoinedNotConnected
                return RcPlayerNote(if (isJoined) "Joined · not connected yet" else "Not joined yet", pulses = true)
            }
            GameViewState.BarState.Disconnected -> return RcPlayerNote("Disconnected", isWarning = true)
            GameViewState.BarState.Reconnecting -> return RcPlayerNote("Reconnecting…", isWarning = true, pulses = true)
            GameViewState.BarState.Ready -> return RcPlayerNote("Ready")
            GameViewState.BarState.Normal -> Unit
        }
        val sub = bar.sub ?: return material?.let { RcPlayerNote(it) }
        val text = if (isNarrow && sub in CLOCK_WAITS) subLine(GameViewState.SubLine.ClockNotStarted, bar.side) else subLine(sub, bar.side)
        if (sub == GameViewState.SubLine.YourMove && material != null) return RcPlayerNote("$text · $material")
        return RcPlayerNote(text, isWarning = sub == GameViewState.SubLine.LowTime || sub == GameViewState.SubLine.Check)
    }

    private val CLOCK_WAITS = setOf(GameViewState.SubLine.YourMoveClockNotStarted, GameViewState.SubLine.ClockStartsAfterYourMove)

    private fun subLine(sub: GameViewState.SubLine, side: Side): String = when (sub) {
        GameViewState.SubLine.YourMove -> "Your move"
        GameViewState.SubLine.YourMoveClockNotStarted -> "Your move · clock not started"
        GameViewState.SubLine.ClockNotStarted -> "Clock not started"
        GameViewState.SubLine.ClockStartsAfterYourMove -> "Clock starts after your move"
        GameViewState.SubLine.StudyLocked -> "Study · moves locked"
        GameViewState.SubLine.Study -> "Study"
        GameViewState.SubLine.RematchStudyLocked -> "${side.label} · moves locked"
        GameViewState.SubLine.RematchStudy -> "${side.label} · study"
        GameViewState.SubLine.PremoveQueued -> "Premove queued"
        GameViewState.SubLine.Check -> "Check"
        GameViewState.SubLine.Promote -> "Promote"
        GameViewState.SubLine.LowTime -> "Low time"
        GameViewState.SubLine.NotJoined -> "Not joined yet"
        GameViewState.SubLine.JoinedNotConnected -> "Joined · not connected yet"
        GameViewState.SubLine.Disconnected -> "Disconnected"
        GameViewState.SubLine.Ready -> "Ready"
        GameViewState.SubLine.Thinking -> "Thinking"
    }

    /** "1184", "1184?" while the rating is provisional. */
    fun rating(value: Int, isProvisional: Boolean): String = "$value${if (isProvisional) "?" else ""}"

    // Status line

    fun status(status: GameViewState.Status, fen: String): String? = when (status) {
        is GameViewState.Status.SelectionHint -> selection(status.square, fen)
        GameViewState.Status.FirstMoveNote -> "Clocks start once both sides have made a first move."
        is GameViewState.Status.RematchYourNote -> "Your first move as ${status.side.label} starts both clocks."
        GameViewState.Status.Check -> "Check · block, capture or move the king"
        GameViewState.Status.ChoosePiece -> "Choose a piece · tap beside it to put the pawn back"
        is GameViewState.Status.PromotionCancelled -> "Promotion cancelled · the pawn is back on ${status.square}"
    }

    private fun selection(name: String, fen: String): String? {
        val square = Square.parse(name) ?: return null
        val chess = try {
            Chess(fen)
        } catch (_: FenException) {
            return null
        }
        val piece = chess[square] ?: return null
        return Descriptions.selectionHint(chess, square) ?: "${piece.kind.label.replaceFirstChar(Char::uppercaseChar)} selected"
    }

    // Messages

    fun moves(count: Int): String = if (count == 1) "1 move" else "$count moves"

    /** The own moves until a draw can be offered again. */
    fun movesUntil(ply: Int, now: Int): Int = maxOf(1, (ply - now + 1) / 2)

    /** "Rxd7": the move is not legal yet, so this is the piece, an x for a capture, and the square. */
    fun premove(uci: String, fen: String): String {
        val move = UciMove.parse(uci) ?: return uci
        val pieces = Fen.placement(fen)
        val piece = pieces[move.from] ?: return move.to.name
        val takes = move.to in pieces
        val steps = move.to.file - move.from.file
        return when {
            piece.kind == PieceKind.KING && move.from.rank == move.to.rank && abs(steps) == 2 -> if (steps > 0) "O-O" else "O-O-O"
            piece.kind == PieceKind.PAWN -> if (takes) "${move.from.fileLetter}x${move.to.name}" else move.to.name
            else -> "${piece.kind.letter.uppercaseChar()}${if (takes) "x" else ""}${move.to.name}"
        }
    }

    /** [graceSeconds]: how long the opponent has, for [GameToastCode.OpponentDisconnected]. */
    fun message(toast: GameToast, seats: Seats, state: GameSnapshot, graceSeconds: Int = 30): String? {
        val p = toast.params
        val opponent = seats.opponent
        fun again() = "You can offer again in ${moves(movesUntil(p.canOfferAtPly ?: 0, state.absolutePly))}."
        return when (toast.code) {
            GameToastCode.Illegal -> p.text ?: "That move isn’t legal. The piece went back."
            GameToastCode.Rejected -> "Move not accepted. The board is back in sync with the server."
            GameToastCode.PremoveSet -> "Premove set: ${premove(p.uci.orEmpty(), state.fen)}. Tap the piece again to cancel."
            GameToastCode.PremoveCancelled -> "Premove cancelled."
            GameToastCode.DrawDeclinedSelf -> "You declined the draw."
            GameToastCode.DrawDeclined -> "$opponent declined the draw. ${again()}"
            GameToastCode.DrawCooldown -> again()
            GameToastCode.RematchDeclined -> "$opponent declined the rematch."
            GameToastCode.RematchExpired -> when (p.reason) {
                "closed" -> "The rematch window has closed. Start a new challenge with $opponent instead."
                "unavailable" -> "$opponent has left the game, so a rematch can’t be offered. Start a new challenge instead."
                "left" -> "Rematch offer expired: $opponent left."
                else -> "Rematch offer expired."
            }
            GameToastCode.RematchAccepted -> "$opponent accepted. Colours swapped: you play ${seats.me.label}."
            GameToastCode.RematchPaywall -> "$opponent can’t play a rematch right now."
            GameToastCode.OpponentDisconnected -> "$opponent disconnected. They have $graceSeconds seconds to reconnect."
            GameToastCode.OpponentReconnected -> "$opponent reconnected."
            GameToastCode.Reconnected -> if (p.san == null) "Back online." else "Back online. ${p.san} was sent."
            GameToastCode.OutboxFull -> "One move is already queued."
            GameToastCode.ServerError -> "Something went wrong on the game server."
            GameToastCode.RateLimited -> "Slow down a little."
            GameToastCode.Draining -> "The server is restarting. Try again in a minute."
            GameToastCode.TookBack -> p.text ?: "Took back your last move."
            GameToastCode.EngineDeclinedDraw ->
                if (p.canOfferAtPly == null) "The engine declined the draw." else "The engine declined the draw. ${again()}"
            GameToastCode.EngineDrawOffered -> "Draw offered. The engine is thinking it over."
            GameToastCode.Hint -> p.text
            GameToastCode.PairCap -> "Casual: you’ve played $PAIR_RATED_CAP rated games with them today."
            GameToastCode.StudyReconnect -> "Reconnecting… the study timer keeps running."
        }
    }

    // Zones

    object Zone {
        const val STUDY_NOTE =
            "Moves are locked while you plan. Then each side gets 30 s for a first move; clocks start once both have moved."
        const val STUDY_NOTE_SHORT = "Moves are locked while you plan."
        const val READY = "I’m Ready · Start When Both Are"
        const val LOADING = "Loading game"
        const val WAITING = "Waiting for opponent"
        const val WAITING_NOTE = "The game starts when both of you are connected."
        const val RECONNECTING = "Reconnecting…"
        const val RESTART_TITLE = "Server update"
        const val RESTART_NOTE = "Back in a few seconds · clocks are paused"
        const val AWAY_TITLE = "Opponent disconnected"
        const val CLOCKS_PENDING = "Clocks start once both sides have made a first move."

        /** Said before the first move of a game against a person: the phone ends the connection soon after the app is left. */
        const val STAY = "Stay in the app. Away for more than 30 seconds, and the game is lost."
        const val ON_THIS_PHONE = "This game stays on this phone. It is not saved to your games and gets no review."
        const val ABORT_NOTE = "No move by then and the game is aborted, unrated."
        const val ERROR_TITLE = "Lost sync with the game server"
        const val ERROR_NOTE = "Your last move is safe. Reload to fetch the current position."
        const val ENDED_TITLE = "This game has already ended"
        const val ENGINE_TITLE = "The engine couldn’t start on this device."
        const val WATCHING_NOTE = "Moves only · sound quiet"

        fun joinedNote(name: String, cancelAt: String?): String = "$name has joined. The game starts when they connect. " +
            if (cancelAt == null) {
                "If they never do, it is cancelled automatically 30 minutes after they joined."
            } else {
                "If they haven’t connected by $cancelAt, it is cancelled automatically."
            }

        fun reconnectNote(queuedSan: String?, isMyClockRunning: Boolean): String? = listOfNotNull(
            "Your clock is running.".takeIf { isMyClockRunning },
            queuedSan?.let { "$it is queued and will be sent when you’re back." },
        ).joinToString(" ").ifEmpty { null }

        fun awayNote(isTheirMove: Boolean): String = if (isTheirMove) {
            "If they don’t come back in time, you win. Their clock keeps running."
        } else {
            "Your clock is running. If they don’t come back, you win."
        }
    }

    // Questions

    fun resignMessage(seats: Seats, state: GameSnapshot, isReviewed: Boolean = true): String {
        if (seats.isBot) return "The engine wins."
        val review = if (isReviewed) " The coach will still review it." else ""
        val stakes = state.stakes ?: return if (state.rated) "${seats.opponent} wins.$review" else "This game isn’t rated.$review"
        val points = abs(stakes.loss)
        if (points == 0) return "${seats.opponent} wins and your rating stays the same.$review"
        return "${seats.opponent} wins and you lose about $points rating ${if (points == 1) "point" else "points"}.$review"
    }

    /** Before the first move of both sides, leaving costs nothing but the game; later it costs the game itself. */
    fun leaveMessage(state: GameSnapshot): String = when (state.phase) {
        GameTurnPhase.Study, GameTurnPhase.FirstMove -> "The game goes on without you. No first move from you, and it is aborted."
        else -> "Your clock keeps running. If you are not back within 30 seconds, you lose the game."
    }

    // Results

    fun result(r: GameViewState.Result, seats: Seats, state: GameSnapshot, lastMove: String?): ResultText {
        val opponent = seats.opponent
        if (r.spectator) {
            val versus = "${seats.names.w} vs ${seats.names.b}"
            return ResultText(RcResultOutcome.Watched, watchedTitle(r, seats), if (lastMove == null) versus else "$versus · $lastMove")
        }
        val move = if (r.beforeFirstMove) "before the first move" else "move ${r.moveNumber}"
        val won = r.kind == GameViewState.Result.Kind.Win
        val outcome = when (r.kind) {
            GameViewState.Result.Kind.Win -> RcResultOutcome.Victory
            GameViewState.Result.Kind.Loss -> RcResultOutcome.Defeat
            GameViewState.Result.Kind.Draw -> RcResultOutcome.Draw
            GameViewState.Result.Kind.Neutral -> RcResultOutcome.Neutral
        }
        fun card(title: String, method: String) = ResultText(outcome, title, method)
        return when (r.method) {
            EndMethod.Checkmate -> card(if (won) "You won by checkmate" else "$opponent won by checkmate", "Checkmate · $move")
            EndMethod.Resignation -> card(if (won) "$opponent resigned" else "You resigned", "Resignation · $move")
            EndMethod.Timeout ->
                if (won) card("You won on time", "$opponent ran out of time · $move") else card("You lost on time", "Your clock ran out · $move")
            EndMethod.TimeoutVsInsufficient -> card(
                "Draw · timeout vs insufficient material",
                if (flagged(state) == seats.me) "Your clock ran out · $move" else "$opponent ran out of time · $move",
            )
            EndMethod.Stalemate -> card("Draw by stalemate", "Stalemate · $move")
            EndMethod.Threefold -> card("Draw by repetition", "Threefold repetition · $move")
            EndMethod.FiftyMove -> card("Draw by 50-move rule", "50 moves without a capture or pawn move · $move")
            EndMethod.InsufficientMaterial -> card("Draw · insufficient material", "${Descriptions.material(state.fen)} · $move")
            EndMethod.Agreement -> card("Draw agreed", "Draw by agreement · $move")
            EndMethod.Abandoned -> if (won) {
                card("You won · $opponent left the game", "Opponent did not reconnect within 30 s")
            } else {
                card("You left the game", "You did not reconnect within 30 s")
            }
            EndMethod.Aborted -> if (r.abortedBy == GameViewState.Result.Aborter.Stale) {
                cancelled(seats, state)
            } else {
                val why = when (r.abortedBy) {
                    GameViewState.Result.Aborter.You -> "You aborted the game"
                    GameViewState.Result.Aborter.Opponent -> "Aborted by $opponent"
                    GameViewState.Result.Aborter.NoShow -> "Opponent didn’t join"
                    else -> "No first move within 30 s"
                }
                card("Game aborted", "$why · not rated")
            }
            // A way to end that this version does not know.
            EndMethod.Unknown -> card(
                if (r.winner == null) "The game is over" else if (won) "You won" else "$opponent won",
                move.replaceFirstChar(Char::uppercaseChar),
            )
        }
    }

    private fun cancelled(seats: Seats, state: GameSnapshot): ResultText {
        if (state.mode != GameMode.Friend) {
            return ResultText(RcResultOutcome.Cancelled, "Game cancelled", "The game never started · not rated")
        }
        val who = when (state.friendSide) {
            null -> "Your friend"
            seats.me -> "You"
            else -> seats.opponent
        }
        return ResultText(
            RcResultOutcome.Cancelled,
            "Challenge cancelled",
            "$who joined but never connected, so it was cancelled after 30 minutes · not rated",
        )
    }

    private fun watchedTitle(r: GameViewState.Result, seats: Seats): String {
        val winner = r.winner?.label.orEmpty()
        return when (r.method) {
            EndMethod.Checkmate -> "$winner wins by checkmate"
            EndMethod.Resignation -> "$winner wins by resignation"
            EndMethod.Timeout -> "$winner wins on time"
            EndMethod.Abandoned -> "$winner wins · ${r.winner?.let { seats.names[it.opposite] }.orEmpty()} left"
            EndMethod.Aborted -> "Game aborted"
            EndMethod.TimeoutVsInsufficient -> "Draw · timeout vs insufficient material"
            EndMethod.Stalemate -> "Draw by stalemate"
            EndMethod.Threefold -> "Draw by repetition"
            EndMethod.FiftyMove -> "Draw by 50-move rule"
            EndMethod.InsufficientMaterial -> "Draw · insufficient material"
            EndMethod.Agreement -> "Draw agreed"
            EndMethod.Unknown -> if (winner.isEmpty()) "The game is over" else "$winner wins"
        }
    }

    private fun flagged(state: GameSnapshot): Side = when {
        state.clocks.w <= 0 && state.clocks.b > 0 -> Side.WHITE
        state.clocks.b <= 0 && state.clocks.w > 0 -> Side.BLACK
        else -> state.turn
    }

    /** "knightowl_88 won by checkmate on move 17." */
    fun endedLine(r: GameViewState.Result?, seats: Seats): String? {
        if (r == null) return null
        if (r.method == EndMethod.Aborted) return "The game was aborted before both sides moved."
        val on = if (r.beforeFirstMove) "before the first move" else "on move ${r.moveNumber}"
        val winner = r.winner
        if (winner == null) {
            val how = when (r.method) {
                EndMethod.Stalemate -> "stalemate"
                EndMethod.Threefold -> "repetition"
                EndMethod.FiftyMove -> "the 50-move rule"
                EndMethod.InsufficientMaterial -> "insufficient material"
                EndMethod.TimeoutVsInsufficient -> "timeout vs insufficient material"
                else -> "agreement"
            }
            return "Drawn by $how $on."
        }
        val how = when (r.method) {
            EndMethod.Checkmate -> " by checkmate"
            EndMethod.Resignation -> " by resignation"
            EndMethod.Timeout -> " on time"
            EndMethod.Abandoned -> " after the opponent left"
            else -> ""
        }
        return "${seats.names[winner]} won$how $on."
    }

    /** "Blitz 1184 → 1192 (+8)". [isProvisional] is the state after the game. */
    fun ratingLine(pool: TimeClass, before: Int, after: Int, delta: Int, isProvisional: Boolean): String {
        val change = if (delta > 0) "+$delta" else if (delta < 0) "−${abs(delta)}" else "0"
        return "${speedName(pool)} $before → ${rating(after, isProvisional)} ($change)"
    }

    /** "11.Bxb5+" of the move that led to [ply], "the start" for the start position. */
    fun viewing(ply: Int, startPly: Int, sans: List<String>): String =
        sans.getOrNull(ply - startPly - 1)?.let { MoveText.numbered(ply, it) } ?: "the start"

    // New games

    fun createError(error: ApiError): String = when {
        error.paywallReason != null -> "A new game needs a membership."
        error.reason == "already_in_game" -> "Finish your game in progress first."
        else -> when (error.code) {
            ApiErrorCode.OFFLINE, ApiErrorCode.NETWORK -> "You’re offline. The new game didn’t start; try again when you’re back online."
            ApiErrorCode.TIMEOUT -> "Starting is taking longer than usual. Try again."
            ApiErrorCode.RATE_LIMITED -> "Too many new games. Try again in ${seconds(error.retryAfterSeconds ?: 60)}."
            else -> "The new game didn’t start. Try again."
        }
    }

    /** "12 s", "2 min" */
    fun seconds(count: Int): String = maxOf(1, count).let { if (it < 90) "$it s" else "${(it + 59) / 60} min" }
}
