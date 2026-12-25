package tech.playchess.replaychess.core.chess.rules

import tech.playchess.replaychess.core.chess.Fixtures
import tech.playchess.replaychess.core.chess.PgnReader
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** `packages/game-core/test/{end,insufficient,fixtures}.test.ts`. */
class GameEndTest {
    private fun after(fen: String, sans: String): Chess =
        Chess(fen).also { chess -> sans.split(' ').forEach { assertNotNull(chess.playSan(it), it) } }

    @Test
    fun `checkmate wins for the mover`() {
        assertEquals(GameEnd(EndMethod.CHECKMATE, Side.BLACK), after(INITIAL_FEN, "f3 e5 g4 Qh4#").detectEnd())
    }

    @Test
    fun `checkmate beats the fifty-move count, stalemate beats insufficient material`() {
        val mate = after("7k/8/6K1/8/8/8/8/R7 w - - 99 120", "Ra8#")
        assertTrue(mate.isFiftyMoves)
        assertEquals(GameEnd(EndMethod.CHECKMATE, Side.WHITE), mate.detectEnd())
        val stalemate = Chess("k7/2K5/2N5/8/8/8/8/8 b - - 0 1")
        assertTrue(stalemate.isStalemate && stalemate.isInsufficientMaterial)
        assertEquals(GameEnd(EndMethod.STALEMATE, null), stalemate.detectEnd())
    }

    @Test
    fun `insufficient material beats the fifty-move count`() {
        val chess = Chess("8/8/4k3/8/8/4K3/8/8 w - - 100 80")
        assertTrue(chess.isFiftyMoves)
        assertEquals(GameEnd(EndMethod.INSUFFICIENT_MATERIAL, null), chess.detectEnd())
    }

    @Test
    fun `threefold repetition by another order of moves`() {
        val sans = "Nf3 Nf6 Nc3 Nc6 Nb1 Nb8 Ng1 Ng8 Nc3 Nc6 Nf3 Nf6 Ng1 Ng8 Nb1 Nb8"
        val chess = after(INITIAL_FEN, sans.substringBeforeLast(' '))
        assertNull(chess.detectEnd())
        chess.playSan("Nb8")
        assertEquals(GameEnd(EndMethod.THREEFOLD, null), chess.detectEnd())
    }

    @Test
    fun `threefold survives a replay and not the loading of the last FEN`() {
        val line = assertNotNull(GameLine.replaySan(INITIAL_FEN, "Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8".split(' ')))
        assertEquals(EndMethod.THREEFOLD, line.end?.method)
        assertNull(Chess(line.fen).detectEnd())
        assertNull(line.takeBack().end)
        assertEquals(EndMethod.THREEFOLD, line.takeBack(3).play("g8f6")?.play("f3g1")?.play("f6g8")?.end?.method)
    }

    @Test
    fun `the fifty-move rule at half-move 100 exactly`() {
        val chess = Chess("8/8/4k3/8/8/4K3/8/R6r w - - 98 120")
        chess.playSan("Ra7")
        assertNull(chess.detectEnd())
        chess.playSan("Rh2")
        assertEquals(GameEnd(EndMethod.FIFTY_MOVE, null), chess.detectEnd())
    }

    @Test
    fun `insufficient material`() {
        val cases = mapOf(
            "8/8/4k3/8/8/4K3/8/8 w - - 0 1" to true,
            "8/8/4k3/8/8/4K3/8/5B2 w - - 0 1" to true,
            "8/8/4k3/8/8/4K3/8/5N2 w - - 0 1" to true,
            "8/8/2b1k3/8/8/4K3/8/5B2 w - - 0 1" to true,
            "8/8/3bk3/8/8/4K3/8/5B2 w - - 0 1" to false,
            "8/8/4k3/8/8/4K3/8/4NN2 w - - 0 1" to false,
            "8/8/4k3/8/8/4K3/4P3/8 w - - 0 1" to false,
        )
        for ((fen, insufficient) in cases) {
            assertEquals(insufficient, Chess(fen).detectEnd()?.method == EndMethod.INSUFFICIENT_MATERIAL, fen)
        }
    }

    @Test
    fun `on time the result depends on the material of the other side`() {
        fun withBlack(black: String) = "$black/8/8/8/8/8/8/4K2Q w - - 0 60"
        for (black in listOf("4k3", "3nk3", "3bk3")) {
            assertEquals(GameEnd(EndMethod.TIMEOUT_VS_INSUFFICIENT, null), flagOutcome(withBlack(black), Side.WHITE), black)
        }
        for (black in listOf("2nnk3", "3pk3", "3rk3", "2bbk3")) {
            assertEquals(GameEnd(EndMethod.TIMEOUT, Side.BLACK), flagOutcome(withBlack(black), Side.WHITE), black)
        }
        assertFalse(canWinOnTime("4k3/8/8/8/8/8/8/4K3 w - - 0 1", Side.BLACK))
        assertEquals(
            GameEnd(EndMethod.TIMEOUT_VS_INSUFFICIENT, null),
            flagOutcome("4k3/8/8/8/8/8/8/Q3K3 w - - 0 1", Side.WHITE),
        )
    }

    @Test
    fun `the PGN files of the rules`() {
        val files = checkNotNull(Fixtures.file("packages/chess-fixtures/pgn/rules").listFiles { file -> file.extension == "pgn" })
        assertEquals(14, files.size)
        for (file in files) {
            val pgn = PgnReader(file.readText())
            val line = pgn.line
            assertEquals(pgn.sans, line.sans, file.name)
            assertEquals(pgn.tags.getValue("RcExpect"), line.end?.method?.wire ?: "none", file.name)
            assertEquals(line, GameLine.replay(line.startFen, line.ucis).lineOrNull, file.name)
            pgn.tags["RcCastling"]?.let { assertEquals(it, line.fen.split(' ')[2], file.name) }
            pgn.tags["RcCheckAfterPly"]?.let { assertTrue(line.prefix(it.toInt()).isCheck, file.name) }
            pgn.tags["RcFlag"]?.let {
                val end = flagOutcome(line.fen, checkNotNull(Side.ofWire(it)))
                assertEquals(pgn.tags["RcFlagOutcome"], end.method.wire, file.name)
            }
        }
    }

    @Test
    fun `a method that this version does not know`() {
        assertEquals(EndMethod.CHECKMATE, EndMethod.ofWire("CHECKMATE"))
        assertEquals(EndMethod.UNKNOWN, EndMethod.ofWire("armageddon"))
    }
}
