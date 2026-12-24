package tech.playchess.replaychess.core.chess.practice

import tech.playchess.replaychess.core.chess.bot.HintArrow
import tech.playchess.replaychess.core.chess.bot.HintProgress
import tech.playchess.replaychess.core.chess.bot.Hints
import tech.playchess.replaychess.core.chess.rules.EndMethod
import tech.playchess.replaychess.core.chess.rules.GameEnd
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** `apps/web/features/practice/{runner,hint,session}.test.ts`. */
class PracticeTest {
    private fun game(moves: String = "", human: Side = Side.WHITE, fen: String = INITIAL_FEN): PracticeGame =
        moves.split(' ').filter { it.isNotEmpty() }.fold(assertNotNull(PracticeGame.start(fen, human))) { game, uci ->
            assertNotNull(game.play(uci), uci)
        }

    private fun PracticeGame.moves() = line.ucis.joinToString(" ")

    @Test
    fun `only legal moves`() {
        val game = game("e2e4 e7e5")
        assertNull(game.play("e4e5"))
        assertNull(game.play("zz"))
        assertTrue(Square.of("f3") in game.line.toChess().destinations(Square.of("g1")))
        assertNull(PracticeGame.start("not a position", Side.WHITE))
    }

    @Test
    fun `positions and labels`() {
        val game = game("e2e4 e7e5 d1h5")
        assertEquals(listOf("1.e4", "1…e5", "2.Qh5"), game.labels)
        assertEquals("d1h5", game.line.lastMove?.uci)
        assertTrue(game.isEngineTurn)
        assertEquals("e2e4", game.line.prefix(1).lastMove?.uci)
        assertEquals(listOf("12…Rb8"), game("a8b8", Side.BLACK, "r3kb1r/p2nqppp/5n2/1p2p1B1/B3P3/1Q6/PPP2PPP/R3K2R b KQkq - 0 12").labels)
    }

    @Test
    fun `take back`() {
        val game = game("e2e4 e7e5 g1f3 b8c6")
        assertEquals("e2e4 e7e5", game.takeBack().moves())
        assertEquals(game.moves(), assertNotNull(game.play("f1c4")).takeBack().moves(), "one ply while the engine thinks")
        assertFalse(game().canTakeBack)
        val empty = game()
        assertSame(empty, empty.takeBack())
        assertSame(empty, empty.reset())
    }

    @Test
    fun `the engine's first move stays`() {
        assertEquals("e2e4", game("e2e4 c7c5", Side.BLACK).takeBack().moves())
        val opened = game("e2e4", Side.BLACK)
        assertTrue(opened.isEngineFirst)
        assertFalse(opened.canTakeBack)
        assertSame(opened, opened.takeBack())
        assertEquals("", opened.reset().moves())
        assertTrue(game(human = Side.WHITE, fen = "8/8/8/8/8/2p5/8/k6K b - - 0 1").isEngineFirst)
    }

    @Test
    fun `the end of a game`() {
        val mate = game("f2f3 e7e5 g2g4 d8h4", Side.BLACK)
        assertEquals(GameEnd(EndMethod.CHECKMATE, Side.BLACK), mate.end)
        assertEquals("Checkmate · you won", mate.resultText)
        assertEquals("Checkmate · the engine won", mate.copy(human = Side.WHITE).resultText)
        assertFalse(mate.isHumanTurn || mate.isEngineTurn)
        assertEquals("Threefold repetition · draw", game("g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1 f6g8").resultText)
        assertEquals("Stalemate · draw", game("b5b6", fen = "k7/8/8/KQ6/8/8/8/8 w - - 0 1").resultText)
        assertEquals("Insufficient material · draw", game("a1b1", fen = "k7/8/8/8/8/8/8/K7 w - - 0 1").resultText)
        assertEquals("Fifty-move rule · draw", game("a1b1", fen = "k7/8/8/8/8/8/R7/K7 w - - 99 80").resultText)
        assertNull(game().resultText)
    }

    @Test
    fun `a game is kept on the device`() {
        val game = game("e2e4 e7e5")
        val saved = assertNotNull(game.save())
        assertEquals("""{"startFen":"$INITIAL_FEN","moves":["e2e4","e7e5"]}""", saved)
        assertEquals(game, PracticeGame.restore(saved, INITIAL_FEN, Side.WHITE))
        assertNull(game().save(), "nothing to keep after a reset")

        fun restore(text: String) = PracticeGame.restore(text, INITIAL_FEN, Side.WHITE)
        assertNull(restore("""{"startFen":"$INITIAL_FEN","moves":["e2e4","e2e4"]}"""))
        assertNull(restore("""{"startFen":"8/8/8/8/8/8/8/k6K w - - 0 1","moves":[]}"""))
        assertNull(restore("{not json"))
        assertNull(restore("""{"startFen":"$INITIAL_FEN","moves":[1.5]}"""))
        val shuffle = List(101) { listOf("g1f3", "g8f6", "f3g1", "f6g8") }.flatten().joinToString(",") { "\"$it\"" }
        assertNull(restore("""{"startFen":"$INITIAL_FEN","moves":[$shuffle]}"""))
    }

    @Test
    fun `hints`() {
        val first = assertNotNull(PracticeText.hint(1, INITIAL_FEN, "g1f3"))
        assertEquals("Hint: look at your knight on g1.", first.text)
        assertNull(first.arrow)
        val second = assertNotNull(PracticeText.hint(2, INITIAL_FEN, "e2e4"))
        assertEquals("Hint: look at your pawn on e2. The arrow shows where it goes.", second.text)
        assertEquals(HintArrow(Square.of("e2"), Square.of("e4")), second.arrow)
        val coached = assertNotNull(PracticeText.hint(2, INITIAL_FEN, "e2e4", CoachHint.text(INITIAL_FEN, "e2e4", 2)))
        assertEquals("e4 is the engine’s move here.", coached.text)
        assertEquals(second.arrow, coached.arrow)
        assertNull(PracticeText.hint(1, INITIAL_FEN, "e7e5"))
        assertNull(PracticeText.hint(1, INITIAL_FEN, "x"))
        assertNull(PracticeText.hint(1, "bad fen", "e2e4"))

        val key = Hints.positionKey(INITIAL_FEN)
        val after = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
        assertEquals(listOf(1, 2, null, 1), listOf(null to INITIAL_FEN, 1 to INITIAL_FEN, 2 to INITIAL_FEN, 2 to after).map { (level, fen) ->
            Hints.nextLevel(level?.let { HintProgress(key, it) }, fen)
        })
    }

    @Test
    fun `the words of the screen`() {
        assertEquals("Engine 1400 plays Black. Untimed and unrated; take back as often as you like.", PracticeText.intro(1400, game()))
        assertEquals("Engine 1400 plays White. The engine moves first.", PracticeText.intro(1400, game(human = Side.BLACK)))
        val going = game("e2e4", Side.BLACK)
        assertEquals("Engine 1400 plays White. Untimed and unrated; take back as often as you like.", PracticeText.intro(1400, going))
        assertEquals("Engine ready · your move as White", PracticeText.ready(Side.WHITE))
    }
}
