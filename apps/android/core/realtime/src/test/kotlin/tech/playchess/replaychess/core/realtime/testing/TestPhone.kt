package tech.playchess.replaychess.core.realtime.testing

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import tech.playchess.replaychess.core.data.model.SocketToken
import tech.playchess.replaychess.core.data.service.RealtimeAuth
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.clock.MonotonicServerClock
import tech.playchess.replaychess.core.realtime.connection.PhoneState
import tech.playchess.replaychess.core.realtime.connection.RealtimeConnection
import tech.playchess.replaychess.core.realtime.connection.RealtimeHub
import tech.playchess.replaychess.core.realtime.connection.SocketTokens
import kotlin.random.Random

@OptIn(ExperimentalCoroutinesApi::class)
/** A phone with the app, on the time of the test, connected to a [FakeServer]. */
internal class TestPhone(private val test: TestScope, signedIn: Boolean = true, private val wall: Long = WALL) : PhoneState {
    /** How long the phone was in deep sleep. Timers do not count that, clocks do. */
    var slept = 0L

    override val network = MutableStateFlow<Long?>(1)
    override val foreground = MutableStateFlow(true)
    val signedIn = MutableStateFlow(signedIn)

    val clock = MonotonicServerClock({ test.testScheduler.currentTime + slept }, { wall + test.testScheduler.currentTime + slept })

    /** The server is 7 seconds ahead of the phone. */
    val server = FakeServer { clock.deviceMillis() + SERVER_AHEAD }

    /** What the web answers when the app asks for a token. */
    var tokenAnswer: () -> SocketTokens.Answer = { SocketTokens.Answer.Token(SocketToken("token$tokensFetched", expiresIn(3600))) }
    var tokensFetched = 0
        private set

    val connection = RealtimeConnection(
        transport = server,
        tokens = {
            tokensFetched++
            tokenAnswer()
        },
        clock = clock,
        phone = this,
        account = this.signedIn.map { if (it) "anna" else null },
        build = "android-1.0.0(1)",
        scope = test.backgroundScope,
        random = Random(1),
    )

    /** Everything that was shown, one after the other. */
    val statuses = mutableListOf<RealtimeStatus>()
    val auths = mutableListOf<RealtimeAuth>()

    init {
        connection.listen(
            object : RealtimeHub.Listener {
                override fun onStatus(status: RealtimeStatus) {
                    statuses += status
                }
            },
        )
        test.runCurrent()
    }

    fun expiresIn(seconds: Long): Long = (clock.deviceMillis() + SERVER_AHEAD) / 1000 + seconds

    companion object {
        const val WALL = 1_800_000_000_000L
        const val SERVER_AHEAD = 7_000L
    }
}
