package tech.playchess.replaychess.core.board

import tech.playchess.replaychess.core.board.render.PictureScaler
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class PictureScalerTest {
    @Test
    fun theLastStepsHalve() {
        assertEquals(listOf(460, 230, 115), PictureScaler.steps(512, 115))
        assertEquals(listOf(520, 260, 130), PictureScaler.steps(512, 130))
        assertEquals(listOf(512, 256, 128, 64), PictureScaler.steps(512, 64))
        assertEquals(listOf(400), PictureScaler.steps(512, 400))
        assertEquals(emptyList(), PictureScaler.steps(512, 512))
    }

    @Test
    fun theFirstStepIsShortForEverySize() {
        for (size in 1..512) {
            val steps = PictureScaler.steps(512, size)
            if (size == 512) continue
            assertEquals(size, steps.last())
            assertTrue(steps.first() / 512.0 in 0.70..1.42, "$size starts with ${steps.first()}")
            assertEquals(steps.drop(1).map { it * 2 }, steps.dropLast(1))
        }
    }
}
