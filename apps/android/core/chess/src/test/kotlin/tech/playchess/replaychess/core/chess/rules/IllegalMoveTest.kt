package tech.playchess.replaychess.core.chess.rules

import kotlinx.serialization.json.jsonObject
import tech.playchess.replaychess.core.chess.Fixtures
import tech.playchess.replaychess.core.chess.objects
import tech.playchess.replaychess.core.chess.string
import tech.playchess.replaychess.core.chess.stringOrNull
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** `packages/game-core/test/explainIllegal.test.ts`. */
class IllegalMoveTest {
    private val cases = Fixtures.fixture("rules/illegal-reasons.json").jsonObject.objects("cases")

    @Test
    fun `every reason and its words`() {
        for (case in cases) {
            val mover = Side.ofWire(case.stringOrNull("mover"))
            val reason = IllegalMove.explain(case.string("fen"), Square.of(case.string("from")), Square.of(case.string("to")), mover)
            assertEquals(case.string("reason"), reason.reason.id, case.string("id"))
            assertEquals(case.string("text"), reason.text, case.string("id"))
            assertEquals("That move isn’t legal: ${case.string("text")}", reason.toast)
        }
        assertEquals(26, cases.size)
        assertEquals(IllegalMove.Reason.entries.map { it.id }.toSet(), cases.map { it.string("reason") }.toSet())
    }

    @Test
    fun `legal moves get no explanation`() {
        assertNull(IllegalMove.explain(Chess(), Square.of("e2"), Square.of("e4")))
        assertNull(IllegalMove.explain(Chess("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2"), Square.of("e5"), Square.of("d6")))
    }

    @Test
    fun `names of the players`() {
        val names = mapOf(Side.WHITE to "knightowl_88", Side.BLACK to "martin_k")
        val reason = IllegalMove.explain(INITIAL_FEN, Square.of("e7"), Square.of("e5"), nameOf = names::getValue)
        assertEquals("that’s martin_k’s piece.", reason.text)
    }
}
