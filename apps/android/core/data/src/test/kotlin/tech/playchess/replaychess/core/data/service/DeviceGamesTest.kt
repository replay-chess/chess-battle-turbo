package tech.playchess.replaychess.core.data.service

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.chess.game.Assists
import tech.playchess.replaychess.core.chess.game.BotJournal
import tech.playchess.replaychess.core.chess.game.ClaimedResult
import tech.playchess.replaychess.core.chess.game.CompleteBody
import tech.playchess.replaychess.core.chess.rules.EndMethod
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.core.data.model.ClockSeconds
import tech.playchess.replaychess.core.data.testing.FakeAuth
import tech.playchess.replaychess.core.data.testing.application
import java.io.File

@RunWith(RobolectricTestRunner::class)
class DeviceGamesTest {
    private val auth = FakeAuth()
    private val clock = FakeClock()
    private val games = DeviceGameFiles(application, auth, clock)
    private val folder = File(application.filesDir, "bot-games")

    private suspend fun start() = games.start(START, Side.BLACK, 1200, ClockSeconds(300, 3))

    @Test
    fun `a game is there after a restart with its journal`() = runTest {
        val game = start()
        assertTrue(DeviceGames.isDeviceGame(game.ref))
        assertFalse(DeviceGames.isDeviceGame("cmf0000000000000000000000"))
        games.save(game.ref, journal(rev = 2, moves = listOf("e2e4", "e7e5")))

        val again = DeviceGameFiles(application, auth, clock).game(game.ref)
        assertEquals(game.copy(journal = journal(rev = 2, moves = listOf("e2e4", "e7e5"))), again)
        assertEquals(1200, again?.botElo)
    }

    @Test
    fun `unfinished is the last played game that is not over`() = runTest {
        assertNull(games.unfinished())
        val first = start()
        clock.now += 1_000
        val second = start()
        assertEquals(second.ref, games.unfinished()?.ref)
        games.save(first.ref, journal(updatedAt = clock.now + 1))
        assertEquals(first.ref, games.unfinished()?.ref)
        games.save(first.ref, journal(updatedAt = clock.now + 2, ended = true))
        assertEquals(second.ref, games.unfinished()?.ref)
        games.remove(second.ref)
        assertNull(games.unfinished())
    }

    @Test
    fun `every account has its own games and a sign-out deletes them`() = runTest {
        val game = start()
        auth.user.value = AuthUser.Known(FakeAuth.BEN)
        assertNull(games.game(game.ref))
        assertNull(games.unfinished())

        auth.user.value = AuthUser.Known(FakeAuth.ANNA)
        assertEquals(game.ref, games.unfinished()?.ref)
        games.onSignOut()
        assertFalse(folder.exists())
        // A game screen that still lives must not bring the file back.
        games.save(game.ref, journal())
        assertFalse(folder.exists())
        auth.user.value = AuthUser.None
        assertNull(games.game(game.ref))
    }

    @Test
    fun `old games go when a new one starts, and a damaged file is no game`() = runTest {
        repeat(25) {
            clock.now += 1_000
            start()
        }
        assertEquals(20, folder.walk().count { it.isFile })
        val newest = checkNotNull(games.unfinished())
        folder.walk().first { newest.ref in it.name }.writeText("{ broken")
        assertNull(games.game(newest.ref))
        assertTrue(games.unfinished()?.ref != newest.ref)
    }

    private fun journal(rev: Int = 0, moves: List<String> = emptyList(), updatedAt: Long = 5, ended: Boolean = false) = BotJournal(
        rev = rev,
        moves = moves,
        clocksMs = emptyList(),
        startedAt = 1,
        assists = Assists(),
        updatedAt = updatedAt,
        pendingComplete = if (!ended) null else CompleteBody(
            rev, moves, emptyList(), ClaimedResult.WHITE, EndMethod.RESIGNATION, Assists(), endedAtClient = updatedAt,
        ),
    )

    private class FakeClock : ServerClock {
        var now = 1_000_000L
        override val offsetMillis: StateFlow<Long> = MutableStateFlow(0L)
        override fun nowMillis() = now
        override fun deviceMillis() = now
        override fun seed(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit
        override fun ping(sentAt: Long, receivedAt: Long, serverNow: Long) = Unit
    }

    private companion object {
        const val START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    }
}
