package tech.playchess.replaychess.core.realtime.fixture

import android.app.Activity
import android.content.Intent
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import tech.playchess.replaychess.core.data.fixture.FixtureFiles
import tech.playchess.replaychess.core.data.model.EndMethod
import tech.playchess.replaychess.core.data.model.GameDetail
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.SocketToken
import tech.playchess.replaychess.core.data.service.LaunchOptions
import tech.playchess.replaychess.core.data.service.RealtimeHold
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.realtime.connection.AndroidPhoneState
import tech.playchess.replaychess.core.realtime.connection.RealtimeConnection
import tech.playchess.replaychess.core.realtime.connection.SocketTokens
import tech.playchess.replaychess.core.realtime.game.LiveGames
import tech.playchess.replaychess.core.realtime.transport.OkHttpSocketTransport
import tech.playchess.replaychess.core.realtime.wire.absolutePly
import tech.playchess.replaychess.core.realtime.wire.child

/** What only a phone can show: its network, its own HTTP and TLS, the scripts in the package, real threads and timers. */
class PhoneSocketTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val options = LaunchOptions().apply { fixtures = "member-default" }
    private val phone = AndroidPhoneState(context)

    private fun connection(scope: CoroutineScope, fixture: DebugFixtureSocket, isReal: Boolean = false) = RealtimeConnection(
        transport = if (isReal) OkHttpSocketTransport("wss://ws-dev.80-225-200-210.sslip.io") else fixture.transport,
        tokens = { SocketTokens.Answer.Token(SocketToken("not a token", Long.MAX_VALUE / 2_000)) },
        clock = fixture.clock,
        phone = phone,
        account = flowOf("anna"),
        build = "android-test(1)",
        scope = scope,
    )

    /** With the app in front. */
    private fun onOneThread(body: suspend (CoroutineScope, Activity) -> Unit) = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default.limitedParallelism(1))
        val screen = InstrumentationRegistry.getInstrumentation()
            .startActivitySync(Intent(context, Activity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        try {
            withTimeout(5_000) { phone.foreground.first { it } }
            body(scope, screen)
        } finally {
            screen.finish()
            scope.cancel()
        }
    }

    @Test
    fun playsAGameFromThePackage() = onOneThread { scope, screen ->
        assertNotNull("the phone has a network", phone.network.value)
        val fixture = DebugFixtureSocket(context, options)
        val hub = connection(scope, fixture)
        val scenario = FixtureFiles(context).scenario("member-default")!!
        val answer: JsonObject = scenario.json("member-default", "GET_api_games_$GAME.json")!!
        val detail = RcJson.decodeFromJsonElement(GameDetail.serializer(), answer.child("body")!!.child("data")!!)
        val live = LiveGames(hub, fixture.clock).open(detail)
        withTimeout(10_000) { live.game.first { it.joined && it.state.phase == GameTurnPhase.Study } }
        live.ready()
        withTimeout(10_000) { live.game.first { it.state.phase == GameTurnPhase.FirstMove } }
        for ((turn, uci) in MOVES.withIndex()) {
            withTimeout(10_000) { live.game.first { it.state.absolutePly == FIRST_PLY + 2 * turn } }
            live.move(uci)
        }
        val result = withTimeout(10_000) { live.game.first { it.state.result != null } }.state.result!!
        assertEquals(EndMethod.Checkmate, result.method)

        // The phone goes to the home screen: nothing is being played, so the connection ends.
        assertEquals(RealtimeStatus.Live, hub.status.value)
        screen.finish()
        withTimeout(5_000) { phone.foreground.first { !it } }
        live.close()
        withTimeout(90_000) { hub.status.first { it == RealtimeStatus.Idle } }
    }

    /** The dev server refuses this token, over a real TLS connection. */
    @Test
    fun reachesTheRealServer() = onOneThread { scope, _ ->
        val hub = connection(scope, DebugFixtureSocket(context, options), isReal = true)
        val refused = scope.async { hub.status.first { it == RealtimeStatus.Unauthorized } }
        hub.hold(RealtimeHold.Game)
        assertEquals(RealtimeStatus.Unauthorized, withTimeout(15_000) { refused.await() })
    }

    private companion object {
        /** The script `friend-game-checkmate`. */
        const val GAME = "cmrh50b6306jk8aecxv603tjf"
        const val FIRST_PLY = 18
        val MOVES = listOf("c3b5", "c4b5", "e1c1", "d1d7", "h1d1", "b5d7", "b3b8", "d1d8")
    }
}
