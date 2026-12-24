package tech.playchess.replaychess

import android.content.Context
import android.content.Intent
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import coil3.SingletonImageLoader
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import tech.playchess.replaychess.core.chess.engine.EngineRequest
import tech.playchess.replaychess.core.data.api.MeApi
import tech.playchess.replaychess.core.data.service.CommandResult
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.launch.DebugParts
import java.time.Instant
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The start for every test on a phone but the live one: recorded answers, a scripted socket, a clock that stands still. The
 * first start of the process decides, so all tests use the same scenario. A socket script starts with the command it waits for.
 */
internal fun fixtureStart(route: String? = null): Intent =
    Intent(ApplicationProvider.getApplicationContext(), MainActivity::class.java)
        .putExtra("rc_fixtures", "member-default")
        .putExtra("rc_route", route)

/** Every service in fixture mode: the same app, only the network, the socket and the clock are replaced. */
@RunWith(AndroidJUnit4::class)
class FixtureModeTest {
    @get:Rule val compose = createEmptyComposeRule()

    private val context: Context = ApplicationProvider.getApplicationContext()

    @Test
    fun everyServiceAnswers() = ActivityScenario.launch<MainActivity>(fixtureStart()).use {
        val services = DebugParts.of(context).services()
        runBlocking {
            withTimeout(30_000) {
                val me = services.session.state.first { it.me != null }.me
                assertEquals(services.api.send(MeApi.me()).data.user.ref, me?.user?.ref)
                services.realtime.status.first { it == RealtimeStatus.Live }
                // Every scenario plays on this evening; a socket script moves the clock on by its few seconds.
                val since = services.clock.nowMillis() - Instant.parse("2026-12-24T18:30:00Z").toEpochMilli()
                assertTrue(since in 0..60_000, "The clock is $since ms from the evening of the scenarios")
                assertTrue(services.realtime.command("presence:watch", buildJsonObject {}) is CommandResult.Ok)
                val line = services.engine.hold().use {
                    services.engine.search(EngineRequest(START, emptyList(), timeLimitMillis = 300)).first()
                }
                assertEquals(4, line.uci.length)
                val picture = ImageRequest.Builder(context).data("fixture://images/avatar-tal").build()
                assertTrue(SingletonImageLoader.get(context).execute(picture) is SuccessResult)
            }
        }
    }

    /** From the socket to the screen: the shell shows what no screen has taken. */
    @Test
    fun anEventOfTheSocketShowsAToast() {
        ActivityScenario.launch<MainActivity>(fixtureStart("/train")).use {
            compose.mainClock.autoAdvance = false
            val realtime = DebugParts.of(context).services().realtime
            val search = buildJsonObject {
                put("tc", "5+3")
                put("position", "legend")
            }
            runBlocking {
                withTimeout(30_000) {
                    realtime.status.first { it == RealtimeStatus.Live }
                    assertTrue(realtime.command("queue:join", search) is CommandResult.Ok)
                }
            }
            // The script finds an opponent six seconds later, and this app has no search on the screen. The clock of the test goes
            // on by hand: left alone it would run ahead and close the toast at once.
            val toast = compose.onAllNodesWithText("Match found on another device")
            repeat(400) {
                if (toast.fetchSemanticsNodes().isNotEmpty()) return@repeat
                Thread.sleep(50)
                compose.mainClock.advanceTimeBy(50)
            }
            compose.onNodeWithText("Open Game").assertExists()
        }
    }

    private companion object {
        const val START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    }
}
