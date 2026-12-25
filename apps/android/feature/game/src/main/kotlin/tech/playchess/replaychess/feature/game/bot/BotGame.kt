package tech.playchess.replaychess.feature.game.bot

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.chess.bot.BotManners
import tech.playchess.replaychess.core.chess.bot.BotPlayer
import tech.playchess.replaychess.core.chess.bot.HintCache
import tech.playchess.replaychess.core.chess.bot.HintView
import tech.playchess.replaychess.core.chess.bot.Hints
import tech.playchess.replaychess.core.chess.engine.EngineException
import tech.playchess.replaychess.core.chess.engine.EngineHost
import tech.playchess.replaychess.core.chess.game.Assists
import tech.playchess.replaychess.core.chess.game.BotJournal
import tech.playchess.replaychess.core.chess.game.CheckpointBody
import tech.playchess.replaychess.core.chess.game.CompleteBody
import tech.playchess.replaychess.core.chess.game.GameResult
import tech.playchess.replaychess.core.chess.game.LocalGame
import tech.playchess.replaychess.core.chess.game.LocalGameStart
import tech.playchess.replaychess.core.chess.game.LocalOutcome
import tech.playchess.replaychess.core.chess.game.LocalPhase
import tech.playchess.replaychess.core.chess.game.Refusal
import tech.playchess.replaychess.core.chess.rules.Move
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import kotlin.random.Random

/** What a bot game starts from: the server's copy, or a game that only this phone knows. */
internal data class BotGameStart(
    val local: LocalGameStart,
    /** 400 to 2200. */
    val botElo: Int,
    /** False: nothing is sent, and the game is gone when it is over. */
    val isOnServer: Boolean = true,
    val isLegend: Boolean = false,
) {
    val ref: String get() = local.ref
}

/** What became of a finished game that was sent. */
internal enum class Delivery {
    /** The server has it, now or from an earlier try. */
    Saved,

    /** The server will never take it: show the server's game instead. */
    Refused,

    /** No connection, a server error, or no membership now. It is tried again later. */
    Failed,
    ;

    companion object {
        /** [status] of the HTTP answer; 0 without one. */
        fun of(status: Int): Delivery = when (status) {
            in 200..299 -> Saved
            403, 404, 409, 422 -> Refused
            else -> Failed
        }
    }
}

/** What a [BotGame] needs from the app: the disk and the server. */
internal interface BotGameLink {
    /** Stores the game. It returns at once; the writes of one game keep their order. */
    fun save(ref: String, journal: BotJournal)

    fun remove(ref: String)

    /** Sends the moves so far. A failure does not matter: the next one or the end covers it. */
    fun checkpoint(ref: String, body: CheckpointBody)

    /** Sends the end, and again after 1, 4 and 15 seconds when it fails. [onDone] comes on the main thread. */
    fun deliver(ref: String, body: CompleteBody, onDone: (Delivery) -> Unit)

    /** The server's present copy, or null when it cannot be read. */
    suspend fun fetch(ref: String): BotGameStart?

    /** The game is on the screen and sends its own end. */
    fun claim(ref: String)

    fun release(ref: String)
}

/** Something the screen answers with a sound, a message or a sheet. */
internal sealed interface BotGameEvent {
    data class Moved(val move: Move) : BotGameEvent
    data class Illegal(val from: Square, val to: Square) : BotGameEvent

    /** "Took back 11.Bxb5+ and 11…Nbd7." */
    data class TookBack(val text: String) : BotGameEvent
    data object DrawOffered : BotGameEvent

    /** The next offer is possible from this absolute ply on. */
    data class DrawDeclined(val canOfferAtPly: Int) : BotGameEvent
    data class DrawTooSoon(val canOfferAtPly: Int) : BotGameEvent
    data class HintShown(val level: Int) : BotGameEvent
    data class Ended(val result: GameResult) : BotGameEvent

    /** The game was replaced by the server's copy. */
    data object Reloaded : BotGameEvent
}

/**
 * A bot game on the screen: the player's actions, the bot's replies, the ends of the clocks, saving and sending. The rules are
 * in [LocalGame]; this class owns the timers and the engine.
 *
 * Call [start] when the game opens, [stop] when it closes, and [setHidden] when it goes out of sight and comes back.
 *
 * @param now milliseconds of a clock that never jumps
 */
internal class BotGame private constructor(
    private var origin: BotGameStart,
    game: LocalGame,
    /** The server has the end already. */
    private var isAcked: Boolean,
    private val engine: EngineHost,
    private val link: BotGameLink,
    private val scope: CoroutineScope,
    private val now: () -> Long,
    private val random: () -> Double,
) {
    var game: LocalGame by mutableStateOf(game)
        private set
    var isThinking: Boolean by mutableStateOf(false)
        private set
    var hint: HintView? by mutableStateOf(null)
        private set

    /** "The engine couldn’t start": [retry] tries again. */
    var engineFailed: Boolean by mutableStateOf(false)
        private set

    /** Hint and undo are offered. A legend's game starts without them until the player turns them on. */
    var allowsAssists: Boolean by mutableStateOf(!origin.isLegend || game.assists != Assists())
        private set

    var onEvent: (BotGameEvent) -> Unit = {}

    val ref: String get() = origin.ref

    /** The server knew the end before this screen opened. */
    val wasOver: Boolean = origin.local.result != null

    private val bot = BotPlayer(engine, origin.ref)
    private val bestMoves = HintCache()
    private var isStarted = false
    private var hiddenSince: Long? = null
    private var checkpointRev = origin.local.rev
    private var checkpointPlies = origin.local.moves.size
    private var isSendingEnd = false
    private var isRefreshing = false
    private var needsFreshEngine = false
    private var engineHold: AutoCloseable? = null
    private var reply: Job? = null
    private var hinting: Job? = null
    private var answering: Job? = null
    private var ticking: Job? = null

    private val canAct: Boolean get() = isStarted && !game.hasEnded

    // The screen

    fun start() {
        if (isStarted) return
        isStarted = true
        link.claim(ref)
        if (wasOver) return link.remove(ref)
        if (game.hasEnded) return sendEnd()
        engineHold = engine.hold()
        save()
        sendCheckpoint()
        schedule()
        letBotMove()
    }

    fun stop() {
        if (!isStarted) return
        if (!game.hasEnded) save()
        sendCheckpoint()
        isStarted = false
        cancelAll()
        engineHold?.close()
        engineHold = null
        link.release(ref)
    }

    /** Out of sight the running clock and the study time stand still, and the bot does not move. */
    fun setHidden(hidden: Boolean) {
        if (hidden == (hiddenSince != null)) return
        val at = now()
        val since = hiddenSince
        hiddenSince = if (hidden) at else null
        if (!canAct) return
        if (since == null) {
            ticking?.cancel()
            cancelReply()
            game = game.hide(at)
            save()
            sendCheckpoint()
        } else {
            val studyEnd = game.studyEndsAt
            game = if (studyEnd == null) game.show(at) else game.copy(studyEndsAt = studyEnd + at - since)
            schedule()
            letBotMove()
        }
    }

    /** Tries the engine again. */
    fun retry() {
        if (!isStarted) return
        needsFreshEngine = engineFailed
        engineFailed = false
        letBotMove()
    }

    // The player

    fun play(move: UciMove) {
        if (!canAct) return
        val hadOffer = game.drawOfferPly != null
        when (val outcome = game.playHuman(move.uci, now())) {
            is LocalOutcome.Done -> {
                hinting?.cancel()
                afterMove(outcome, hadOffer)
                letBotMove()
            }
            is LocalOutcome.Refused -> if (outcome.reason == Refusal.ILLEGAL) onEvent(BotGameEvent.Illegal(move.from, move.to))
        }
    }

    /** "I'm Ready" */
    fun endStudy() {
        if (!canAct || game.phase != LocalPhase.STUDY) return
        game = game.endStudy()
        changed()
        letBotMove()
    }

    fun resign() = end(game.resign(now()))

    val canAbort: Boolean get() = !game.hasEnded && game.plies < 2

    fun abort() = end(game.abort(now()))

    private fun end(outcome: LocalOutcome) {
        if (!canAct || outcome !is LocalOutcome.Done) return
        game = outcome.game
        changed()
        announceEnd()
    }

    /** Turns hint and undo on or off in a legend's game. */
    fun setAssists(on: Boolean) {
        allowsAssists = on || !origin.isLegend
    }

    val canUndo: Boolean get() = !game.hasEnded && game.line.moves.any { it.side == game.human }

    /** Takes back the player's last move, and the reply when there is one. */
    fun undo() {
        if (!allowsAssists || !canAct) return
        cancelReply()
        val undone = game.undo(now()) ?: return letBotMove()
        answering?.cancel()
        hinting?.cancel()
        game = undone.game
        changed(isNewPosition = true)
        onEvent(BotGameEvent.TookBack(undone.text))
        letBotMove()
    }

    /** The next hint for this position: first the piece, then the move. After both the move again, which does not count. */
    fun showHint() {
        if (!allowsAssists || !canAct || !game.isHumanTurn) return
        val line = game.line
        val level = Hints.nextLevel(game.hint, line.fen)
        val known = bestMoves[line.fen]
        if (known != null) return show(Hints.view(level ?: 2, line.fen, known), isNew = level != null)
        hinting?.cancel()
        hinting = scope.launch {
            val best = try {
                bot.bestMove(line)
            } catch (_: EngineException) {
                engineFailed = true
                return@launch
            } ?: return@launch
            bestMoves[line.fen] = best
            if (canAct && game.line.fen == line.fen) show(Hints.view(level ?: 2, line.fen, best), isNew = level != null)
        }
    }

    private fun show(hint: HintView?, isNew: Boolean) {
        if (hint == null) return
        this.hint = hint
        if (!isNew) return
        game = game.hintShown(hint.level)
        save()
        onEvent(BotGameEvent.HintShown(hint.level))
    }

    /** The bot answers after about two seconds. */
    fun offerDraw() {
        if (!canAct || game.phase != LocalPhase.PLAYING || game.plies < 2 || game.drawOfferPly != null) return
        val offer = game.offerDraw() as? LocalOutcome.Done ?: return onEvent(BotGameEvent.DrawTooSoon(game.canOfferAtPly))
        game = offer.game
        onEvent(BotGameEvent.DrawOffered)
        save()
        val line = game.line
        val answerAt = now() + BotManners.drawAnswerDelayMillis(random())
        answering?.cancel()
        answering = scope.launch {
            val value = try {
                bot.evaluate(line)
            } catch (_: EngineException) {
                null
            }
            delay(answerAt - now())
            if (!canAct || game.drawOfferPly != line.ply) return@launch
            val answer = game.answerDraw(BotManners.acceptsDraw(game.plies, value), now()) as? LocalOutcome.Done ?: return@launch
            game = answer.game
            changed()
            if (game.hasEnded) announceEnd() else announceDecline()
        }
    }

    // The bot

    private fun letBotMove() {
        if (!canAct || hiddenSince != null || engineFailed || !game.isBotTurn || reply?.isActive == true) return
        isThinking = true
        val line = game.line
        val job = scope.launch {
            val uci = try {
                if (needsFreshEngine) engine.newGame()
                needsFreshEngine = false
                bot.move(line, origin.botElo)
            } catch (_: EngineException) {
                isThinking = false
                engineFailed = true
                return@launch
            }
            delay(BotManners.thinkDelayMillis(random(), line.toChess().legalUciMoves().size, game.botMillis(now())))
            isThinking = false
            playForBot(uci)
        }
        reply = job
    }

    /** Plays the engine's move, or the first legal one when it cannot be played. */
    private fun playForBot(uci: String) {
        if (!canAct) return
        val hadOffer = game.drawOfferPly != null
        val outcome = game.playBot(uci, now()) as? LocalOutcome.Done
            ?: BotPlayer.firstLegalMove(game.line)?.let { game.playBot(it, now()) as? LocalOutcome.Done }
            ?: return
        reply = null
        afterMove(outcome, hadOffer)
    }

    private fun afterMove(done: LocalOutcome.Done, hadOffer: Boolean) {
        game = done.game
        changed(isNewPosition = true)
        done.move?.let { onEvent(BotGameEvent.Moved(it)) }
        announceEnd()
        // A move made while an offer stands is the bot's no.
        if (hadOffer && !game.hasEnded) {
            answering?.cancel()
            announceDecline()
        }
    }

    private fun cancelReply() {
        reply?.cancel()
        reply = null
        isThinking = false
    }

    private fun cancelAll() {
        cancelReply()
        listOf(hinting, answering, ticking).forEach { it?.cancel() }
    }

    // Changes

    /** After every change of the game: save it, set the timer, send what is due. */
    private fun changed(isNewPosition: Boolean = false) {
        if (isNewPosition || game.hasEnded) hint = null
        if (game.hasEnded) {
            cancelAll()
            save()
            sendEnd()
            return
        }
        save()
        schedule()
        if (game.plies - checkpointPlies >= LocalGame.CHECKPOINT_PLIES) sendCheckpoint()
    }

    private fun announceEnd() {
        game.result?.takeIf { game.hasEnded }?.let { onEvent(BotGameEvent.Ended(it)) }
    }

    private fun announceDecline() = onEvent(BotGameEvent.DrawDeclined(game.canOfferAtPly))

    private fun schedule() {
        ticking?.cancel()
        if (!canAct || hiddenSince != null) return
        val at = game.nextTickAt ?: return
        ticking = scope.launch {
            delay(at - now())
            val next = game.tick(now())
            if (!canAct) return@launch
            if (next === game) return@launch schedule()
            game = next
            changed()
            announceEnd()
            letBotMove()
        }
    }

    // Saving and sending

    private fun save() = link.save(ref, game.journal(now()))

    private fun sendCheckpoint() {
        if (!origin.isOnServer || game.hasEnded || game.rev <= checkpointRev) return
        checkpointRev = game.rev
        checkpointPlies = game.plies
        link.checkpoint(ref, game.checkpointBody())
    }

    /** Sends the end. One that fails to go stays on the disk and goes later. */
    private fun sendEnd() {
        if (!origin.isOnServer) return link.remove(ref)
        val body = game.completeBody(game.result?.endedAt ?: now()) ?: return
        if (isSendingEnd || isAcked) return
        isSendingEnd = true
        link.deliver(ref, body) { delivery ->
            isSendingEnd = false
            when (delivery) {
                // Kept until the server's own ended game is shown: a copy read before the end must not bring it back.
                Delivery.Saved -> {
                    isAcked = true
                    link.save(ref, game.journal(now()).copy(completeAcked = true))
                }
                Delivery.Refused -> {
                    link.remove(ref)
                    scope.launch { refresh() }
                }
                Delivery.Failed -> Unit
            }
        }
    }

    /** The network is back: an end that still waits goes out. */
    fun connectionReturned() {
        if (isStarted && game.hasEnded && !wasOver) sendEnd()
    }

    /**
     * Reads the server's copy and shows it when it is newer or over. Call it when the server refused something, such as a new
     * game made from this one.
     */
    suspend fun refresh() {
        if (!origin.isOnServer || !isStarted || isRefreshing) return
        isRefreshing = true
        val fresh = try {
            link.fetch(ref)
        } finally {
            isRefreshing = false
        }
        if (fresh == null || !isStarted) return
        val isOver = fresh.local.result != null
        val isRefused = game.hasEnded && !isAcked && !isSendingEnd
        val isNews = if (isOver) !game.hasEnded || isRefused else !game.hasEnded && fresh.local.rev > game.rev
        if (!isNews) return
        val newer = LocalGame.start(fresh.local, now()) ?: return
        cancelAll()
        hint = null
        origin = fresh
        game = newer
        checkpointRev = fresh.local.rev
        checkpointPlies = fresh.local.moves.size
        isAcked = isOver
        if (isOver) link.remove(ref) else save()
        onEvent(BotGameEvent.Reloaded)
        schedule()
        letBotMove()
    }

    companion object {
        /** Null when the moves of the game are not legal. [journal]: what the phone stored; the newer one of the two counts. */
        fun open(
            start: BotGameStart,
            journal: BotJournal?,
            engine: EngineHost,
            link: BotGameLink,
            scope: CoroutineScope,
            now: () -> Long,
            random: () -> Double = Random.Default::nextDouble,
        ): BotGame? {
            val stored = journal?.takeIf { start.local.result == null && it.isNewerThan(start.local.rev) }
                ?.let { LocalGame.resume(start.local, it, now()) }
            val game = stored ?: LocalGame.start(start.local, now()) ?: return null
            return BotGame(start, game, isAcked = stored != null && journal.completeAcked, engine, link, scope, now, random)
        }
    }
}
