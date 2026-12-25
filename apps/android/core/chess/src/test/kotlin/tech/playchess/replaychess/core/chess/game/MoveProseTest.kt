package tech.playchess.replaychess.core.chess.game

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import tech.playchess.replaychess.core.chess.rules.Side

class MoveProseTest {
    private fun moves(sentence: String, vararg pawnMoves: String) =
        MoveProse.parts(sentence, pawnMoves.toSet()).filter { it.san != null }.map { it.text to it.san }

    @Test
    fun `moves with and without a number`() {
        assertEquals(
            listOf("19.Qd2" to "Qd2", "19…Rxf5+" to "Rxf5", "Nbxd2" to "Nbxd2"),
            moves("19.Qd2 allowed 19…Rxf5+, and later Nbxd2."),
        )
        assertEquals(listOf("5... O-O" to "O-O", "12. O-O-O" to "O-O-O"), moves("After 5... O-O and 12. O-O-O"))
        assertEquals(listOf("exd8=Q#" to "exd8=Q", "a8=N" to "a8=N"), moves("exd8=Q# or a8=N"))
    }

    @Test
    fun `a square is no move, unless it has a number or is known as one`() {
        assertEquals(emptyList<Any>(), moves("Your knight on c3 and the pawn on b3 are weak."))
        assertEquals(listOf("17.b3" to "b3"), moves("17.b3 leaves c3 weak"))
        assertEquals(listOf("b3" to "b3"), moves("Instead of b3 look at c3", "b3"))
    }

    @Test
    fun `words that only look like moves stay words`() {
        assertEquals(emptyList<Any>(), moves("Rapid 10+0, C59, engine1 and tal_fan_77"))
    }

    @Test
    fun `the parts are the whole sentence`() {
        val sentence = "21.Bxc6 allowed 21…Qxc6, which takes your bishop on c6."
        assertEquals(sentence, MoveProse.parts(sentence).joinToString("") { it.text })
        assertEquals(emptyList<MoveProse.Part>(), MoveProse.parts(""))
    }

    @Test
    fun `the number tells the side`() {
        assertEquals(19 to Side.WHITE, MoveProse.numberOf("19.Qd2"))
        assertEquals(19 to Side.BLACK, MoveProse.numberOf("19…Bg3"))
        assertEquals(4 to Side.BLACK, MoveProse.numberOf("4... Nf6"))
        assertNull(MoveProse.numberOf("Nf6"))
    }
}
