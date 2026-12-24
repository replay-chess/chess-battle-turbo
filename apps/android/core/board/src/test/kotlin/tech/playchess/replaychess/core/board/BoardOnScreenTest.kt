package tech.playchess.replaychess.core.board

import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.TouchInjectionScope
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.board.input.BoardController
import tech.playchess.replaychess.core.board.model.BoardEvent
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The whole board as the person and TalkBack meet it. */
@RunWith(RobolectricTestRunner::class)
class BoardOnScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private val events = mutableListOf<BoardEvent>()
    private var model by mutableStateOf(play(INITIAL_FEN))

    private fun play(fen: String, lastMove: UciMove? = null): BoardModel {
        val chess = Chess(fen)
        return BoardModel(fen, lastMove = lastMove, input = BoardInput.Move(chess.turn, chess.destinations()))
    }

    private lateinit var controller: BoardController

    private fun show() = compose.setContent {
        RcTheme(dark = false) {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                val scope = rememberCoroutineScope()
                controller = remember { BoardController(scope) }
                RcBoard(controller, model, Modifier.size(320.dp)) { events += it }
            }
        }
    }

    private fun board() = compose.onNodeWithTag(BoardTags.BOARD)

    private fun TouchInjectionScope.square(name: String) =
        Offset((name[0] - 'a' + 0.5f) * width / 8, ('8' - name[1] + 0.5f) * height / 8)

    private fun moves() = events.filterIsInstance<BoardEvent.Move>().map { it.move.toString() }

    @Test
    fun `a move with two taps`() {
        show()
        board().performTouchInput { click(square("e2")) }
        board().performTouchInput { click(square("e4")) }
        assertEquals(listOf("e2e4"), moves())
    }

    @Test
    fun `a move with a drag`() {
        show()
        board().performTouchInput {
            down(square("g1"))
            for (step in 1..5) moveTo(square("g1") + (square("f3") - square("g1")) * (step / 5f))
            up()
        }
        assertEquals(listOf("g1f3"), moves())
    }

    @Test
    fun `a drag to a square that is not allowed says so`() {
        show()
        board().performTouchInput {
            down(square("g1"))
            for (step in 1..5) moveTo(square("g1") + (square("g4") - square("g1")) * (step / 5f))
            up()
        }
        assertEquals(emptyList(), moves())
        assertTrue(events.any { it is BoardEvent.Illegal })
    }

    @Test
    fun `TalkBack finds all squares and plays with them`() {
        show()
        for (file in 'a'..'h') for (rank in 1..8) compose.onNodeWithTag(BoardTags.square("$file$rank")).assertExists()
        compose.onNodeWithContentDescription("e2, white pawn").performClick()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "selected"))
        compose.onNodeWithContentDescription("e4, empty").performClick()
        assertEquals(listOf("e2e4"), moves())
    }

    @Test
    fun `a pawn on the last rank asks what it becomes`() {
        model = play("8/4P1k1/8/8/8/8/6K1/8 w - - 0 1")
        show()
        board().performTouchInput { click(square("e7")) }
        board().performTouchInput { click(square("e8")) }
        assertEquals(emptyList(), moves())
        compose.onNodeWithContentDescription("Promote to knight").performClick()
        assertEquals(listOf("e7e8n"), moves())
    }

    @Test
    fun `while a piece slides nothing is composed`() {
        show()
        compose.waitForIdle()
        val first = compositions()
        compose.mainClock.autoAdvance = false
        val move = UciMove.parse("e2e4")!!
        model = play(Chess(INITIAL_FEN).apply { play(move) }.fen, move)
        Snapshot.sendApplyNotifications()
        // The new position is composed and measured once.
        repeat(3) { compose.mainClock.advanceTimeByFrame() }
        val before = compositions()
        assertTrue(before > first)
        val places = (1..5).map {
            compose.mainClock.advanceTimeByFrame()
            compose.runOnIdle { controller.stage.place(requireNotNull(controller.stage.spriteOn(move.to))) }
        }
        assertEquals(5, places.toSet().size, "The pawn does not move: $places")
        assertEquals(before, compositions())
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
    }

    @Test
    fun `while a finger drags a piece nothing is composed`() {
        show()
        board().performTouchInput {
            down(square("e2"))
            moveTo(square("e3"))
        }
        compose.waitForIdle()
        val before = compositions()
        val finger = controller.finger
        for (step in 1..10) board().performTouchInput { moveTo(square("e3") + Offset(step * 2f, -step * 9f)) }
        compose.waitForIdle()
        assertTrue(finger.y - controller.finger.y > 40)
        assertEquals(before, compositions())
        board().performTouchInput { up() }
    }

    private fun compositions(): Long = Recomposer.runningRecomposers.value.sumOf { it.changeCount }
}
