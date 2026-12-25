package tech.playchess.replaychess.feature.review.practice

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.chess.bot.BotEngine
import tech.playchess.replaychess.core.chess.bot.BotManners
import tech.playchess.replaychess.core.chess.bot.BotPlayer
import tech.playchess.replaychess.core.chess.bot.HintView
import tech.playchess.replaychess.core.chess.engine.EngineException
import tech.playchess.replaychess.core.chess.engine.EngineHost
import tech.playchess.replaychess.core.chess.game.MoveText
import tech.playchess.replaychess.core.chess.practice.CoachHint
import tech.playchess.replaychess.core.chess.practice.PracticeGame
import tech.playchess.replaychess.core.chess.practice.PracticeText
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.Move
import tech.playchess.replaychess.core.data.model.HintQuestion
import kotlin.random.Random

/**
 * Practice on the screen: the member's moves, the engine's replies, take back, looking back, and hints.
 *
 * @param source where the position comes from: `game`, `position` or `fen`. It is part of the engine's dice
 * @param coachWords the coach's words for a hint, or null when they cannot be had. Without the coach the hints keep their plain words
 * @param onChange after every move, with the move, and after a take-back or a reset, with null
 */
internal class PracticeSession(
    start: PracticeGame,
    source: String,
    val elo: Int,
    private val engine: EngineHost,
    private val scope: CoroutineScope,
    private val coachWords: (suspend (HintQuestion) -> String?)? = null,
    private val random: () -> Double = Random.Default::nextDouble,
    private val onChange: (PracticeGame, Move?) -> Unit = { _, _ -> },
) {
    var game: PracticeGame by mutableStateOf(start)
        private set
    var isReady: Boolean by mutableStateOf(false)
        private set

    /** "Engine didn’t start." Call [retry]. */
    var hasFailed: Boolean by mutableStateOf(false)
        private set
    var isThinking: Boolean by mutableStateOf(false)
        private set

    /** The engine looks for the hint. */
    var isSearching: Boolean by mutableStateOf(false)
        private set
    var hint: HintView? by mutableStateOf(null)
        private set

    /** Moves in the position the member looks at; null: the live one. */
    var viewed: Int? by mutableStateOf(null)
        private set

    private val player = BotPlayer(engine, BotEngine.practiceSeed(source))
    private var hold: AutoCloseable? = null
    private var starting: Job? = null
    private var reply: Job? = null
    private var search: Job? = null

    /** The move of the hint on the screen. */
    private var best: String? = null
    private val served = HashMap<String, String>()

    // The screen

    /** The screen is in front. */
    fun start() {
        if (hold != null) return
        hold = engine.hold()
        if (isReady) letEngineMove() else prepare()
    }

    /** Nobody looks: the engine rests. */
    fun stop() {
        hold?.close()
        hold = null
        starting?.cancel()
        cancelSearch()
        cancelReply()
    }

    private fun prepare() {
        starting?.cancel()
        starting = scope.launch {
            try {
                engine.newGame()
                isReady = true
                letEngineMove()
            } catch (_: EngineException) {
                hasFailed = true
            }
        }
    }

    fun retry() {
        hasFailed = false
        if (isReady) letEngineMove() else prepare()
    }

    // The member

    val canPlay: Boolean get() = isReady && !hasFailed && !isThinking && viewed == null && game.isHumanTurn

    fun play(uci: String) {
        if (canPlay) game.play(uci)?.let(::moved)
    }

    val canTakeBack: Boolean get() = game.canTakeBack && viewed == null

    fun takeBack() {
        if (!canTakeBack) return
        cancelReply()
        game = game.takeBack()
        changed(null)
    }

    val canReset: Boolean get() = game.line.size > 0

    fun reset() {
        if (!canReset) return
        cancelReply()
        game = game.reset()
        changed(null)
    }

    /** Looks at the position after [count] moves. The engine waits until the member is back at the live position. */
    fun view(count: Int) {
        viewed = count.coerceAtLeast(0).takeIf { it < game.line.size }
        if (viewed == null) letEngineMove() else cancelReply()
    }

    /** The position on the board. */
    val shown: GameLine get() = viewed?.let { game.line.prefix(it) } ?: game.line

    private fun moved(next: PracticeGame) {
        game = next
        changed(next.line.lastMove)
    }

    private fun changed(move: Move?) {
        viewed = null
        cancelSearch()
        hint = null
        best = null
        onChange(game, move)
        letEngineMove()
    }

    // The engine

    private fun letEngineMove() {
        if (hold == null || !isReady || hasFailed || viewed != null || !game.isEngineTurn || reply != null) return
        isThinking = true
        val line = game.line
        reply = scope.launch {
            val next = try {
                coroutineScope {
                    val pause = launch { delay(BotManners.thinkDelayMillis(random(), LEGAL_MOVES, null)) }
                    val move = async { player.move(line, elo) }.await()
                    pause.join()
                    game.play(move)
                }
            } catch (_: EngineException) {
                null
            }
            reply = null
            isThinking = false
            if (next == null) hasFailed = true else moved(next)
        }
    }

    private fun cancelReply() {
        reply?.cancel()
        reply = null
        isThinking = false
    }

    // Hints

    /** False when both hints of this position were shown. */
    val canHint: Boolean get() = canPlay && !isSearching && hint?.level != 2

    fun showHint() {
        if (!canHint) return
        best?.let { return show(2, it) }
        isSearching = true
        val line = game.line
        search = scope.launch {
            val move = try {
                player.bestMove(line)
            } catch (_: EngineException) {
                null
            }
            isSearching = false
            if (move == null) hasFailed = true else show(1, move)
        }
    }

    private fun cancelSearch() {
        search?.cancel()
        isSearching = false
    }

    /** The plain words, or with the coach its own template at once and then what the server says. */
    private fun show(level: Int, move: String) {
        val fen = game.line.fen
        best = move
        if (coachWords == null) {
            hint = PracticeText.hint(level, fen, move)
            return
        }
        val key = CoachHint.cacheKey(fen, move, level)
        val shown = PracticeText.hint(level, fen, move, served[key] ?: CoachHint.text(fen, move, level))
        hint = shown
        if (shown == null || key in served) return
        scope.launch {
            val words = coachWords.invoke(HintQuestion(fen, level, move, emptyList())) ?: return@launch
            served[key] = words
            if (hint == shown) hint = shown.copy(text = words)
        }
    }

    // Words

    val intro: String get() = PracticeText.intro(elo, game)

    /** The line under the board. Null when the game is over: show the result. */
    val status: String?
        get() = when {
            hasFailed -> PracticeText.FAILED
            !isReady -> PracticeText.STARTING
            viewed != null -> PracticeText.VIEWING
            game.end != null -> null
            game.isHumanTurn -> PracticeText.ready(game.human)
            else -> PracticeText.THINKING
        }

    /** Beside the engine's name. */
    val engineNote: String
        get() = if (hasFailed) "Not started" else if (!isReady) "Loading" else if (isThinking) "Thinking" else "Ready"

    /** Beside the member's name. */
    val memberNote: String
        get() = when {
            viewed != null -> "Viewing"
            game.end != null -> "Game over"
            !isReady -> "Waiting for the engine"
            game.isHumanTurn -> "Your move"
            else -> "Engine to move"
        }

    /** "Practice board. Position after 12.Ba4. White to move. Your move." */
    val boardLabel: String
        get() {
            val line = shown
            val place = line.lastMove?.let { "Position after ${MoveText.numbered(line.ply, it.san)}." } ?: "Start position."
            return "Practice board. $place ${line.turn.label} to move.${if (canPlay) " Your move." else ""}"
        }

    private companion object {
        /** About how many moves there are: the engine's pause depends on it only with a clock. */
        const val LEGAL_MOVES = 20
    }
}
