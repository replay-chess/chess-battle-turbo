package tech.playchess.replaychess.feature.game

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Before
import org.junit.Test
import tech.playchess.replaychess.core.chess.game.BotJournal
import tech.playchess.replaychess.core.chess.game.LocalGameStart
import tech.playchess.replaychess.core.chess.game.LocalPhase
import tech.playchess.replaychess.core.chess.rules.EndMethod
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.TimeControl
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.auth.AuthUser
import tech.playchess.replaychess.feature.game.bot.BotGame
import tech.playchess.replaychess.feature.game.bot.BotGameEvent
import tech.playchess.replaychess.feature.game.bot.BotGameStart
import tech.playchess.replaychess.feature.game.bot.Delivery
import tech.playchess.replaychess.feature.game.bot.toBotGame
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val REF = "c0000000000000000000000b1"

@OptIn(ExperimentalCoroutinesApi::class)
class BotGameTest {
    private val events = mutableListOf<BotGameEvent>()

    @Before
    fun main() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After
    fun noMain() = Dispatchers.resetMain()

    private fun start(
        human: Side = Side.WHITE,
        startFen: String = INITIAL_FEN,
        clock: TimeControl? = null,
        moves: List<String> = emptyList(),
        study: Long? = null,
        isLegend: Boolean = false,
        isOnServer: Boolean = true,
    ) = BotGameStart(LocalGameStart(REF, startFen, human, clock, moves, studyMillis = study, rev = moves.size), 1200, isOnServer, isLegend)

    private fun play(scenario: suspend TestScope.() -> Unit) = runTest(UnconfinedTestDispatcher()) { scenario() }

    private suspend fun TestScope.open(world: World, start: BotGameStart): BotGame {
        val game = assertNotNull(world.bots.open(start, backgroundScope) { NOW + testScheduler.currentTime })
        game.onEvent = { events += it }
        game.start()
        return game
    }

    private fun BotGame.play(uci: String) = play(assertNotNull(UciMove.parse(uci)))

    @Test
    fun `a whole game to mate is saved, sent and forgotten`() = play {
        val world = World(backgroundScope, ScriptedEngine("e7e5", "b8c6", "g8f6")) { if (it.path.endsWith("complete")) COMPLETED else null }
        val game = open(world, start())
        for ((move, plies) in listOf("e2e4" to 2, "d1h5" to 4, "f1c4" to 6)) {
            game.play(move)
            assertTrue(until { game.game.plies == plies }, move)
            assertEquals(plies, world.journals.files[REF]?.moves?.size)
        }
        game.play("h5f7")
        val end = assertNotNull(game.game.result)
        assertEquals(EndMethod.CHECKMATE, end.method)
        assertEquals(Side.WHITE, end.winner)
        assertTrue(events.last() is BotGameEvent.Ended)
        val body = assertNotNull(world.api.sentTo("complete").single().body).jsonObject
        assertEquals("w", body.getValue("result").jsonPrimitive.content)
        assertEquals("checkmate", body.getValue("method").jsonPrimitive.content)
        assertEquals(7, body.getValue("moves").jsonArray.size)
        assertEquals("user_anna", world.api.sentTo("complete").single().account)
        assertEquals(true, world.journals.files[REF]?.completeAcked)
        game.stop()
        assertNull(world.journals.files[REF], "nobody needs the journal of a saved game")
        assertEquals(0, world.engine.holds)
    }

    @Test
    fun `the engine opens when it is White, and a take back brings both moves back`() = play {
        val game = open(World(backgroundScope, ScriptedEngine("e2e4", "g1f3")), start(human = Side.BLACK))
        assertTrue(game.isThinking)
        assertTrue(until { game.game.plies == 1 })
        assertFalse(game.isThinking)
        assertFalse(game.canUndo, "the engine's own first move is not the player's to take back")
        game.play("e7e5")
        assertTrue(until { game.game.plies == 3 })
        game.undo()
        assertEquals(1, game.game.plies)
        assertEquals(1, game.game.assists.undos)
        assertTrue((events.last() as BotGameEvent.TookBack).text.startsWith("Took back"))
        assertTrue(game.game.isHumanTurn)
    }

    @Test
    fun `an undo while the engine thinks takes back one move and the engine stays quiet`() = play {
        val game = open(World(backgroundScope, ScriptedEngine("e7e5")), start())
        game.play("e2e4")
        assertTrue(game.isThinking)
        game.undo()
        advanceTimeBy(20_000)
        assertEquals(0, game.game.plies)
        assertFalse(game.isThinking)
    }

    @Test
    fun `hints come in two steps, count once each and go with the next move`() = play {
        val game = open(World(backgroundScope, ScriptedEngine("e7e5")), start())
        game.showHint()
        assertTrue(until { game.hint != null })
        assertEquals(1, game.hint?.level)
        assertNull(game.hint?.arrow)
        game.showHint()
        assertEquals(2, game.hint?.level)
        assertEquals("g1", game.hint?.arrow?.from?.name)
        game.showHint()
        assertEquals(2, game.game.assists.hints, "the same hint again does not count")
        game.play("e2e4")
        assertNull(game.hint)
        game.showHint()
        assertNull(game.hint, "no hint while the engine thinks")
    }

    @Test
    fun `a legend's game starts without help, and with a study time`() = play {
        val game = open(World(backgroundScope, ScriptedEngine("e7e5")), start(study = 15_000, isLegend = true))
        assertFalse(game.allowsAssists)
        game.showHint()
        assertNull(game.hint)
        game.play("e2e4")
        assertEquals(0, game.game.plies, "moves are locked while the study time runs")
        assertTrue(until(16_000) { game.game.phase == LocalPhase.PLAYING })
        game.setAssists(true)
        game.play("e2e4")
        assertTrue(until { game.game.plies == 2 })
        game.undo()
        assertEquals(0, game.game.plies)
    }

    @Test
    fun `ready ends the study time`() = play {
        val game = open(World(backgroundScope), start(study = 15_000))
        game.endStudy()
        assertEquals(LocalPhase.PLAYING, game.game.phase)
    }

    @Test
    fun `an illegal move changes nothing and is reported`() = play {
        val game = open(World(backgroundScope), start())
        game.play("e2e5")
        assertEquals(0, game.game.plies)
        assertTrue(events.single() is BotGameEvent.Illegal)
    }

    @Test
    fun `an engine that cannot start is said, and a second try plays on`() = play {
        val world = World(backgroundScope, ScriptedEngine("e7e5"))
        world.engine.isBroken = true
        val game = open(world, start())
        game.play("e2e4")
        assertTrue(until { game.engineFailed })
        assertFalse(game.isThinking)
        world.engine.isBroken = false
        game.retry()
        assertTrue(until { game.game.plies == 2 })
        assertFalse(game.engineFailed)
    }

    @Test
    fun `the clock runs out`() = play {
        val game = open(World(backgroundScope, ScriptedEngine("e7e5", "b8c6")), start(clock = TimeControl(60, 0)))
        game.play("e2e4")
        assertTrue(until { game.game.plies == 2 })
        assertTrue(until(70_000) { game.game.hasEnded })
        assertEquals(EndMethod.TIMEOUT, game.game.result?.method)
        assertEquals(Side.BLACK, game.game.result?.winner)
    }

    @Test
    fun `out of sight the clock stands still`() = play {
        val game = open(World(backgroundScope, ScriptedEngine("e7e5", "b8c6")), start(clock = TimeControl(60, 0)))
        game.play("e2e4")
        assertTrue(until { game.game.plies == 2 })
        game.setHidden(true)
        advanceTimeBy(600_000)
        assertFalse(game.game.hasEnded)
        game.setHidden(false)
        val left = game.game.clocks.remaining(Side.WHITE, NOW + testScheduler.currentTime)
        assertTrue(left > 55_000, "$left ms left")
        game.play("g1f3")
        assertTrue(until { game.game.plies == 4 })
    }

    @Test
    fun `the engine does not move while nobody looks`() = play {
        val game = open(World(backgroundScope, ScriptedEngine("e7e5")), start())
        game.play("e2e4")
        game.setHidden(true)
        advanceTimeBy(60_000)
        assertEquals(1, game.game.plies)
        game.setHidden(false)
        assertTrue(until { game.game.plies == 2 })
    }

    @Test
    fun `a killed app goes on from the journal`() = play {
        val world = World(backgroundScope, ScriptedEngine("e7e5", "b8c6"))
        val first = open(world, start(clock = TimeControl(300, 3)))
        first.play("e2e4")
        assertTrue(until { first.game.plies == 2 })
        // Killed: no stop, nothing sent. The server still has an empty game.
        val again = open(world, start(clock = TimeControl(300, 3)))
        assertEquals(listOf("e2e4", "e7e5"), again.game.line.ucis)
        assertTrue(again.game.isHumanTurn)
        again.play("g1f3")
        assertTrue(until { again.game.plies == 4 })
    }

    @Test
    fun `a draw is answered, and the answer can be no`() = play {
        val game = open(World(backgroundScope, ScriptedEngine("e7e5", "b8c6")), start())
        game.offerDraw()
        assertTrue(events.isEmpty(), "no draw before both sides moved")
        game.play("e2e4")
        assertTrue(until { game.game.plies == 2 })
        game.offerDraw()
        assertEquals(BotGameEvent.DrawOffered, events.last())
        advanceTimeBy(3_000)
        assertTrue(events.last() is BotGameEvent.DrawDeclined)
        game.offerDraw()
        assertTrue(events.last() is BotGameEvent.DrawTooSoon)
    }

    @Test
    fun `checkpoints go out every ten plies and when the game is left`() = play {
        val world = World(backgroundScope, ScriptedEngine("b8c6", "c6b8", "b8c6", "g8f6", "f6g8", "g8f6"))
        val game = open(world, start())
        for ((n, move) in "g1f3 e2e3 d2d3 c2c3 b2b3".split(" ").withIndex()) {
            assertTrue(world.api.sentTo("checkpoint").isEmpty())
            game.play(move)
            assertTrue(until { game.game.plies == 2 * n + 2 })
        }
        assertEquals(1, world.api.sentTo("checkpoint").size)
        game.play("a2a3")
        assertTrue(until { game.game.plies == 12 })
        game.stop()
        assertEquals(2, world.api.sentTo("checkpoint").size)
        assertEquals(12, assertNotNull(world.api.sentTo("checkpoint").last().body).jsonObject.getValue("rev").jsonPrimitive.int)
    }

    @Test
    fun `an end without a network goes out when it returns`() = play {
        var isOnline = false
        val world = World(backgroundScope) { if (isOnline && it.path.endsWith("complete")) COMPLETED else null }
        val game = open(world, start())
        game.play("e2e4")
        game.resign()
        advanceTimeBy(25_000)
        assertEquals(4, world.api.sentTo("complete").size, "once, and after 1, 4 and 15 seconds")
        assertNotNull(world.journals.files[REF]?.pendingComplete)
        game.stop()
        assertNotNull(world.journals.files[REF], "it still has to go")

        world.bots.start()
        isOnline = true
        world.system.online.value = false
        world.system.online.value = true
        assertTrue(until { world.journals.files.isEmpty() })
        assertEquals("b", assertNotNull(world.api.sentTo("complete").last().body).jsonObject.getValue("result").jsonPrimitive.content)
        assertNotNull(world.bots.completed[REF])
    }

    @Test
    fun `nothing is sent for a person who signed out`() = play {
        val world = World(backgroundScope)
        val game = open(world, start())
        game.play("e2e4")
        world.auth.user.value = AuthUser.None
        game.resign()
        advanceTimeBy(30_000)
        assertTrue(world.api.sent.isEmpty())
    }

    @Test
    fun `journals that nobody can use are removed, a running game stays`() = play {
        val world = World(backgroundScope)
        val game = open(world, start())
        game.play("e2e4")
        assertTrue(until { game.game.plies == 2 })
        val running = assertNotNull(world.journals.files[REF])
        game.stop()
        world.journals.files["old"] = running.copy(updatedAt = NOW - 8L * 24 * 3_600_000)
        world.journals.files["done"] = running.copy(completeAcked = true)
        world.bots.flush()
        assertEquals(setOf(REF), world.journals.files.keys)
        assertEquals(running, BotJournal.decode(running.encode()))
    }

    @Test
    fun `a game on this phone only sends nothing and leaves nothing`() = play {
        val world = World(backgroundScope, ScriptedEngine("e7e5"))
        val device = world.deviceGames.start(INITIAL_FEN, Side.WHITE, 800, null)
        val game = open(world, device.toBotGame())
        game.play("e2e4")
        assertTrue(until { game.game.plies == 2 })
        assertEquals(2, world.deviceGames.game(device.ref)?.journal?.moves?.size)
        game.resign()
        game.stop()
        assertTrue(world.api.sent.isEmpty())
        assertNull(world.deviceGames.game(device.ref))
    }

    @Test
    fun `an abort counts only before both sides moved`() = play {
        val game = open(World(backgroundScope, ScriptedEngine("e7e5")), start())
        assertTrue(game.canAbort)
        game.play("e2e4")
        assertTrue(until { game.game.plies == 2 })
        assertFalse(game.canAbort)
    }

    @Test
    fun `what the answer of the server means`() {
        assertEquals(Delivery.Saved, Delivery.of(200))
        assertEquals(Delivery.Refused, Delivery.of(409))
        assertEquals(Delivery.Refused, Delivery.of(422))
        assertEquals(Delivery.Failed, Delivery.of(0))
        assertEquals(Delivery.Failed, Delivery.of(402))
        assertEquals(Delivery.Failed, Delivery.of(503))
    }

    @Test
    fun `a running game of the server becomes a game on the phone`() {
        val start = assertNotNull(fixture("cmf8klfshmvb3n26ffkbl678w").toBotGame())
        assertNull(start.local.result)
        assertTrue(start.isOnServer)
        assertTrue(start.botElo in 400..2200)
        assertEquals(start.local.moves.size, start.local.clocksMillis.size.takeIf { start.local.timeControl != null } ?: start.local.moves.size)
        val over = assertNotNull(fixture("cm1e6x3849urjy8wo1l2qtji2").toBotGame())
        assertEquals(EndMethod.RESIGNATION, over.local.result?.method)
        assertNull(fixture("cmtbait8rmurmdru1jnnrkb5e").toBotGame(), "a game against a person is no bot game")
    }
}
