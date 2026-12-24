package tech.playchess.replaychess.core.board

import tech.playchess.replaychess.core.board.model.PieceDiff
import tech.playchess.replaychess.core.board.model.PlacedPiece
import tech.playchess.replaychess.core.board.model.diffPieces
import tech.playchess.replaychess.core.board.model.placedPieces
import tech.playchess.replaychess.core.chess.rules.Square
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** The `diffPieces` cases of `apps/web/components/board/geometry.test.ts`. */
class PieceDiffTest {
    private val start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    private val afterE4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"

    private fun diff(before: String, after: String, move: String? = null, generation: Int = 0) =
        diff(placedPieces(before), after, move, generation)

    private fun diff(before: List<PlacedPiece>, after: String, move: String? = null, generation: Int = 0) =
        diffPieces(before, after, move?.let { Square.of(it.take(2)) to Square.of(it.takeLast(2)) }, generation)

    private fun PieceDiff.on(square: String) = pieces.single { it.square == Square.of(square) }

    @Test
    fun theMovedPieceKeepsItsNameAndSlides() {
        val diff = diff(start, afterE4, "e2e4")
        assertEquals("P@e2", diff.on("e4").id)
        assertEquals(Square.of("e2"), diff.on("e4").from)
        assertEquals(1, diff.pieces.count { it.from != null })
        assertEquals(0, diff.removed.size)
        assertEquals("K@e1", diff.on("e1").id)
    }

    @Test
    fun aMoveIsFoundWithoutBeingTold() {
        val diff = diff(start, "rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1")
        assertEquals("N@g1", diff.on("f3").id)
        assertEquals(Square.of("g1"), diff.on("f3").from)
    }

    @Test
    fun aCapturedPieceIsRemoved() {
        val diff = diff("4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1", "4k3/8/8/3P4/8/8/8/4K3 b - - 0 1", "e4d5")
        assertEquals("P@e4", diff.on("d5").id)
        assertEquals(listOf("p@d5"), diff.removed.map { it.id })
    }

    @Test
    fun castlingMovesTheRookToo() {
        val short = diff("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1", "e1g1")
        assertEquals("K@e1", short.on("g1").id)
        assertEquals("R@h1", short.on("f1").id)
        assertEquals(Square.of("h1"), short.on("f1").from)
        assertNull(short.on("a1").from)
        assertEquals(0, short.removed.size)
        val long = diff("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", "2kr3r/8/8/8/8/8/8/R3K2R w KQ - 1 2", "e8c8")
        assertEquals("r@a8", long.on("d8").id)
        assertNull(long.on("h8").from)
    }

    @Test
    fun enPassantRemovesThePawnFromItsOwnSquare() {
        val diff = diff("4k3/8/8/3Pp3/8/8/8/4K3 w - e6 0 2", "4k3/8/4P3/8/8/8/8/4K3 b - - 0 2", "d5e6")
        assertEquals("P@d5", diff.on("e6").id)
        assertEquals(listOf(Square.of("e5")), diff.removed.map { it.square })
    }

    @Test
    fun aPromotionSlidesAsAPawn() {
        val diff = diff("8/1P3k2/8/8/8/8/8/4K3 w - - 0 1", "1N6/5k2/8/8/8/8/8/4K3 b - - 0 1", "b7b8")
        val knight = diff.on("b8")
        assertEquals("P@b7", knight.id)
        assertEquals('N', knight.piece.fenLetter)
        assertEquals('P', knight.fromPiece?.fenLetter)
        assertEquals(0, diff.removed.size)
    }

    @Test
    fun aCaptureWithPromotionIsFoundWithoutBeingTold() {
        val diff = diff("r7/1P3k2/8/8/8/8/8/4K3 w - - 0 1", "Q7/5k2/8/8/8/8/8/4K3 b - - 0 1")
        assertEquals('P', diff.on("a8").fromPiece?.fenLetter)
        assertEquals(Square.of("b7"), diff.on("a8").from)
        assertEquals(listOf("r@a8"), diff.removed.map { it.id })
    }

    @Test
    fun aNewPieceAppearsWithoutASlide() {
        val diff = diff("4k3/8/8/8/8/8/8/4K3 w - - 0 1", "4k3/8/8/8/8/8/8/R3K3 w - - 0 1", generation = 7)
        assertEquals("R@a1#7", diff.on("a1").id)
        assertNull(diff.on("a1").from)
    }

    @Test
    fun steppingBackSlidesBackAlsoWithAnOldHint() {
        val forward = diff(start, afterE4, "e2e4")
        val back = diff(forward.pieces, start, "e2e4")
        assertEquals("P@e2", back.on("e2").id)
        assertEquals(Square.of("e4"), back.on("e2").from)
    }

    @Test
    fun everyIdIsUnique() {
        val diff = diff(start, "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3")
        assertEquals(diff.pieces.size, diff.pieces.distinctBy { it.id }.size)
    }
}
