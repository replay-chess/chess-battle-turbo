package tech.playchess.replaychess

import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.util.Log
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelected
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.board.BoardTags
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Move
import tech.playchess.replaychess.core.chess.rules.PieceKind
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import kotlin.test.assertNotNull

/**
 * Plays whole games on the screen, against the engine or a person, from the first move to the result card. It needs a running
 * server and games that wait there, so without its arguments it is skipped:
 *
 * `adb shell am instrument -w -e class tech.playchess.replaychess.WholeGameTest -e rcServer local -e rcTicket <ticket>
 * -e rcGames /game/<ref>:w,/game/<ref>:b tech.playchess.replaychess.test/androidx.test.runner.AndroidJUnitRunner`
 *
 * Without `rcTicket` the person who is signed in plays. A game that starts from another position needs it as a third part, with
 * `_` for the blanks: `/game/<ref>:w:<fen>`. `rcMoves`: resign after that many own moves. `rcDrag`: every other move
 * is dragged. What happened goes to the log as `RcGame`.
 */
@RunWith(AndroidJUnit4::class)
class WholeGameTest {
    @get:Rule val compose = createEmptyComposeRule()

    private val options = InstrumentationRegistry.getArguments()

    /** The half-moves before the start position. */
    private var firstPly = 0

    @Test
    fun wholeGames() {
        val games = options.getString("rcGames")
        assumeTrue(games != null)
        for ((number, game) in games!!.split(',').withIndex()) {
            val (route, side) = game.split(':')
            val fen = game.split(':').getOrNull(2)?.replace('_', ' ') ?: INITIAL_FEN
            val start = Intent(ApplicationProvider.getApplicationContext<Context>(), MainActivity::class.java)
                .putExtra("rc_server", options.getString("rcServer"))
                .putExtra("rc_route", route)
            if (number == 0) options.getString("rcTicket")?.let { start.putExtra("rc_ticket", it) }
            ActivityScenario.launch<MainActivity>(start).use { play(route, if (side == "w") Side.WHITE else Side.BLACK, fen) }
        }
    }

    private fun play(route: String, me: Side, fen: String) {
        firstPly = fen.split(' ').let { (it[5].toInt() - 1) * 2 + if (it[1] == "b") 1 else 0 }
        waitFor("the board", 90_000) { sees(hasTestTag(BoardTags.BOARD)) }
        if (sees(hasText("I’m Ready", substring = true))) compose.onNode(hasText("I’m Ready", substring = true)).performClick()
        val chess = Chess(fen)
        val most = options.getString("rcMoves")?.toInt() ?: Int.MAX_VALUE
        var mine = 0
        var slowest = 0L
        while (true) {
            if (chess.turn != me) {
                val last = shownMove()?.takeIf { it.startsWith(name(chess.history.size)) }
                val sent = SystemClock.elapsedRealtime()
                waitFor("an answer to $last", 120_000) { isOver() || shownMove()?.startsWith(name(chess.history.size + 1)) == true }
                if (isOver()) break
                slowest = maxOf(slowest, SystemClock.elapsedRealtime() - sent)
                val answer = shownMove()?.substringAfterLast(", ")
                assertNotNull(chess.playSan("$answer"), "$answer cannot be played in ${chess.fen}")
                if (chess.isCheckmate || chess.isStalemate) break
            }
            if (mine == most) {
                resign()
                break
            }
            val move = chess.choice()
            play(move, me, isDrag = options.getString("rcDrag") != null && mine % 2 == 1)
            chess.play(move.uci)
            mine++
            if (chess.isCheckmate || chess.isStalemate) break
            waitFor("${move.san} on the screen", 30_000) {
                isOver() || shownMove().let { it != null && !it.startsWith(name(chess.history.size - 1)) }
            }
        }
        waitFor("the result", 60_000) { isOver() }
        val card = compose.onAllNodes(hasAnyAncestor(hasTestTag("game-over"))).fetchSemanticsNodes()
            .flatMap { it.config.getOrNull(SemanticsProperties.Text).orEmpty() }.map { it.text }
        say("$route: $mine moves as $me, longest answer $slowest ms, ${card.joinToString(" | ")}")
        say("$route: ${chess.history.joinToString(" ") { it.uci }}")
        SystemClock.sleep(options.getString("rcLinger")?.toLong() ?: 3_000)
    }

    private fun play(move: Move, me: Side, isDrag: Boolean) {
        val board = compose.onNodeWithTag(BoardTags.BOARD)
        val from = move.uci.take(2)
        val to = move.uci.substring(2, 4)
        if (isDrag) {
            board.performTouchInput { swipe(middle(from, me, width), middle(to, me, width), durationMillis = 250) }
        } else {
            for (square in listOf(from, to)) board.performTouchInput { click(middle(square, me, width)) }
        }
        // The queen lies on the square of the pawn.
        if (move.promotion != null) {
            compose.waitForIdle()
            if (sees(hasText("Choose a piece", substring = true))) board.performTouchInput { click(middle(to, me, width)) }
        }
    }

    private fun middle(square: String, me: Side, width: Int): Offset {
        val file = square[0] - 'a'
        val rank = '8' - square[1]
        val (x, y) = if (me == Side.WHITE) file to rank else 7 - file to 7 - rank
        return Offset((x + 0.5f) * width / 8, (y + 0.5f) * width / 8)
    }

    private fun resign() {
        compose.onNode(hasContentDescription("More: ", substring = true)).performClick()
        waitFor("the menu", 10_000) { sees(hasText("Resign…")) }
        compose.onNode(hasText("Resign…")).performClick()
        waitFor("the question", 10_000) { sees(hasText("Resign")) }
        compose.onNode(hasText("Resign")).performClick()
    }

    private fun isOver() = sees(hasTestTag("game-over"))

    /** The last move in the strip: "12. Black, Nxd4". The words before the comma tell two equal captures apart. */
    private fun shownMove(): String? = compose.onAllNodes(isSelected() and hasAnyAncestor(hasTestTag("move-strip"))).fetchSemanticsNodes()
        .firstOrNull()?.config?.getOrNull(SemanticsProperties.ContentDescription)?.firstOrNull()

    /** How the strip names the half-move [ply], counted from one. */
    private fun name(ply: Int) = (firstPly + ply).let { "${(it + 1) / 2}. ${if (it % 2 == 1) "White" else "Black"}," }

    private fun sees(what: SemanticsMatcher) = compose.onAllNodes(what).fetchSemanticsNodes().isNotEmpty()

    private fun waitFor(what: String, millis: Long, isTrue: () -> Boolean) = compose.waitUntil(what, millis, isTrue)

    private fun say(text: String) {
        text.chunked(3_000).forEach { Log.i("RcGame", it) }
    }

    /** A beginner who takes what hangs and sees a mate in one. */
    private fun Chess.choice(): Move = legalMoves().maxBy { move ->
        play(move.uci)
        val score = when {
            isCheckmate -> 100_000
            isStalemate || isThreefoldRepetition -> if (balance(move.side) > 0) -5_000 else 5_000
            else -> balance(move.side) - worst() + (hash(move) and 7)
        }
        undo()
        score
    }

    private fun hash(move: Move) = move.uci.hashCode() xor (move.uci.hashCode() ushr 5)

    /** What the side to move wins at once: a mate, or the best capture that is not taken back. */
    private fun Chess.worst(): Int {
        val taker = turn
        val before = balance(taker)
        return legalMoves().maxOf { answer ->
            play(answer.uci)
            val gain = when {
                isCheckmate -> 50_000
                answer.captured == null -> balance(taker) - before
                else -> balance(taker) - before - if (attackers(Square.of(answer.uci.substring(2, 4)), taker.opposite).isEmpty()) 0 else worth(answer.piece)
            }
            undo()
            gain
        }
    }

    /** Material in hundredths of a pawn, and a little for pieces in the middle and pawns that run. */
    private fun Chess.balance(side: Side): Int = pieces.entries.sumOf { (square, piece) ->
        val file = square.name[0] - 'a'
        val rank = square.name[1] - '1'
        val middle = 6 - (maxOf(3 - file, file - 4, 0) + maxOf(3 - rank, rank - 4, 0))
        val place = when (piece.kind) {
            PieceKind.PAWN -> 3 * (if (piece.side == Side.WHITE) rank else 7 - rank) + middle
            PieceKind.KING -> if (pieces.size > 12) -middle else middle
            else -> 3 * middle
        }
        (worth(piece.kind) + place) * if (piece.side == side) 1 else -1
    }

    private fun worth(kind: PieceKind) = when (kind) {
        PieceKind.PAWN -> 100
        PieceKind.KNIGHT -> 300
        PieceKind.BISHOP -> 310
        PieceKind.ROOK -> 500
        PieceKind.QUEEN -> 900
        PieceKind.KING -> 0
    }
}
