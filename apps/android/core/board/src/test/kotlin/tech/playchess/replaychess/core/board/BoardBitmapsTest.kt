package tech.playchess.replaychess.core.board

import androidx.test.core.app.ApplicationProvider
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.GraphicsMode
import tech.playchess.replaychess.core.board.render.BoardBitmaps
import tech.playchess.replaychess.core.board.render.PieceShade
import tech.playchess.replaychess.core.board.render.PieceSize
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/** A board that changes its size must not lose its pieces while the new pictures are being made. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class BoardBitmapsTest {
    private val resources get() = ApplicationProvider.getApplicationContext<android.content.Context>().resources

    private fun size(canvas: Int, shade: PieceShade = PieceShade.None) = PieceSize(canvas, shade, 1f)

    @Test
    fun `the nearest size stands in until the right one is there`() {
        assertNull(BoardBitmaps.standIn(size(60)))
        BoardBitmaps.piecesNow(resources, size(40))
        BoardBitmaps.piecesNow(resources, size(58))
        BoardBitmaps.piecesNow(resources, size(61, PieceShade.Standing))
        assertEquals(size(58), assertNotNull(BoardBitmaps.standIn(size(60))).first)
        assertEquals(size(61, PieceShade.Standing), assertNotNull(BoardBitmaps.standIn(size(90, PieceShade.Lifted))).first)
    }
}
