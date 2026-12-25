package tech.playchess.replaychess.feature.review

import androidx.compose.ui.test.onNodeWithText
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.GraphicsMode
import tech.playchess.replaychess.core.data.route.GamesFilter
import tech.playchess.replaychess.feature.review.archive.ArchiveModel
import tech.playchess.replaychess.feature.review.archive.ArchiveScreen
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** What failed for want of a network comes by itself when there is one again. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ReconnectTest : PictureTest("Phone") {
    private val network = MutableStateFlow(false)
    private val api = FakeApi().apply { problem = FakeApi.OFFLINE }
    private val session = FakeSession.of()

    private fun archive(): ArchiveModel = ArchiveModel(GamesFilter(), api, session, FakeClock(), FakeNews().news).also { model ->
        draw("reconnect", fakeServices(session, network = network)) { ArchiveScreen(model) }
    }

    private fun reconnect() {
        api.problem = null
        network.value = true
        compose.mainClock.advanceTimeBy(3_000)
        compose.waitForIdle()
    }

    @Test
    fun `the error page loads again`() {
        val model = archive()
        compose.onNodeWithText("Couldn’t load your games").assertExists()
        reconnect()
        assertEquals(ArchiveModel.Phase.Ready, model.phase)
        compose.onNodeWithText("Couldn’t load your games").assertDoesNotExist()
    }

    @Test
    fun `the games of the last visit are asked for again, once`() {
        api.keeps = true
        val model = archive()
        assertTrue(model.isStale)
        val asked = api.count("/api/me/games")
        reconnect()
        assertFalse(model.isStale)
        assertEquals(asked + 1, api.count("/api/me/games"))
        network.value = false
        network.value = true
        compose.mainClock.advanceTimeBy(3_000)
        assertEquals(asked + 1, api.count("/api/me/games"))
    }
}
