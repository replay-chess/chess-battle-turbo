package tech.playchess.replaychess.feature.game

import androidx.compose.runtime.snapshots.Snapshot
import androidx.lifecycle.ViewModelStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.HttpMethod
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.realtime.game.BotGameView
import tech.playchess.replaychess.core.realtime.game.GameScreenState
import tech.playchess.replaychess.core.realtime.game.GameToastCode
import tech.playchess.replaychess.core.realtime.game.viewState
import tech.playchess.replaychess.feature.game.bot.toBotGame
import tech.playchess.replaychess.feature.game.bot.toSnapshot
import tech.playchess.replaychess.feature.game.copy.LegendCopy
import tech.playchess.replaychess.feature.game.model.GameExit
import tech.playchess.replaychess.feature.game.model.GameOverModel
import tech.playchess.replaychess.feature.game.model.GameStage
import tech.playchess.replaychess.feature.game.model.GameViewModel
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class GameStageTest {
    @Before
    fun main() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After
    fun noMain() = Dispatchers.resetMain()

    private fun test(scenario: suspend TestScope.() -> Unit) = runTest(UnconfinedTestDispatcher()) { scenario() }

    /** Lets the flows over Compose state run, as a frame of the screen does. */
    private suspend fun settle(millis: Long = 20) {
        Snapshot.sendApplyNotifications()
        delay(millis)
        Snapshot.sendApplyNotifications()
        delay(1)
    }

    private suspend fun eventually(millis: Long = 10_000, isTrue: () -> Boolean): Boolean {
        repeat((millis / 20).toInt()) {
            if (isTrue()) return true
            settle()
        }
        return isTrue()
    }

    private suspend fun TestScope.device(
        world: World,
        ref: String = "cmf8klfshmvb3n26ffkbl678w",
    ): GameStage {
        val detail = fixture(ref)
        val start = assertNotNull(detail.toBotGame())
        val now = { NOW + testScheduler.currentTime }
        val bot = assertNotNull(world.bots.open(start, backgroundScope, now))
        return GameStage.device(start, bot, detail.snapshot, detail.positionSlug, now, world.services, backgroundScope).also { it.setInSight(true) }
    }

    private fun TestScope.world(
        engine: ScriptedEngine = ScriptedEngine(),
        scenario: String = "member-default",
        answer: suspend (ApiRequest<*>) -> JsonElement? = { fixtures(it, scenario) },
    ) = World(backgroundScope, engine, scenario, answer)

    private fun refusal(status: Int): Nothing = throw ApiException(ApiError("refused", status = status))

    private fun noMembership(): Nothing =
        throw ApiException(ApiError(ApiErrorCode.SUBSCRIPTION_REQUIRED, status = 402, details = json("""{"reason":"trial_used"}""").jsonObject))

    @Test
    fun `a game against the engine looks like any other game to the screen`() = test {
        val world = world()
        val stage = device(world)
        val game = stage.controller.game
        assertEquals(GameTurnPhase.Playing, game.state.phase)
        assertEquals(GameScreenState.Bot, game.viewState(stage.controller.now).primary)
        assertTrue(stage.isBot && stage.isOnServer && stage.canHaveReview)
        assertNotNull(game.bot)
        assertNull(stage.message(game.viewState(stage.controller.now)))
    }

    @Test
    fun `a new game takes the place of the old one, and its journal goes`() = test {
        val world = world()
        val stage = device(world)
        val swapped = stage.mySide!!.opposite
        assertTrue(eventually { world.journals.files.isNotEmpty() })
        stage.playAgain(BotGameView.Creating.Rematch)
        assertTrue(eventually { stage.exit != null })
        assertIs<GameExit.Game>(stage.exit)
        val body = assertNotNull(world.api.sentTo("/api/games").single().body).jsonObject
        assertEquals(stage.ref, body.getValue("parentGameRef").jsonPrimitive.content)
        assertEquals("rematch", body.getValue("reason").jsonPrimitive.content)
        assertNotNull(world.api.sentTo("/api/games").single().idempotencyKey)
        assertTrue(eventually { world.journals.files.isEmpty() })
        assertNotNull(swapped)
    }

    @Test
    fun `a new game that a lapsed member may not start opens the paywall and keeps the old one`() = test {
        val world = world { if (it.path == "/api/games") noMembership() else fixtures(it) }
        val stage = device(world)
        stage.playAgain(BotGameView.Creating.Restart)
        assertTrue(eventually { stage.exit != null })
        assertIs<GameExit.Paywall>(stage.exit)
        assertNull(stage.controller.game.bot?.creating)
        assertNotNull(stage.controller.game.bot?.createError)
    }

    @Test
    fun `a new game without a network says so`() = test {
        val world = world { if (it.path == "/api/games") null else fixtures(it) }
        val stage = device(world)
        stage.playAgain(BotGameView.Creating.Rematch)
        assertTrue(eventually { stage.controller.game.bot?.createError != null })
        assertNull(stage.exit)
        assertFalse(stage.controller.game.state.phase == GameTurnPhase.Ended)
    }

    @Test
    fun `a legend's game has its names, its study words and what the legend played`() = test {
        val world = world()
        val stage = device(world, "cmhhzd6ogh2vyuyd4dyi8mrq9")
        val legend = assertNotNull(stage.legend)
        assertEquals("Morphy", legend.heroName)
        assertEquals(legend.heroSide == stage.mySide, stage.playsAs?.me == "Morphy")
        assertEquals(stage.playsAs?.opponent, stage.seats.opponent)
        assertTrue(stage.playsAs?.opponent.orEmpty().isNotEmpty() && "Engine" !in stage.seats.opponent)
        assertTrue(legend.heroName in LegendCopy.versus(legend))
        val teaser = LegendCopy.teaser(null, legend.heroName, myMoves = 0, plies = 0, isOffline = true)
        assertEquals(LegendCopy.SAVED_OFFLINE, teaser.head)
    }

    @Test
    fun `a game of somebody without a membership stays on the phone`() = test {
        val world = world(ScriptedEngine("e7e5"), scenario = "non-member")
        val device = world.deviceGames.start(INITIAL_FEN, Side.WHITE, 800, null)
        val now = { NOW + testScheduler.currentTime }
        val bot = assertNotNull(world.bots.open(device.toBotGame(), backgroundScope, now))
        val base = device.toSnapshot(world.session.state.value.me, now())
        val stage = GameStage.device(device.toBotGame(), bot, base, null, now, world.services, backgroundScope)
        stage.setInSight(true)
        assertFalse(stage.canHaveReview)
        assertEquals("vs Engine 800 · unrated", stage.state.header.right)
        stage.controller.move(UciMove.parse("e2e4")!!)
        assertTrue(eventually { stage.plies == 2 })
        stage.controller.resign()
        settle()
        assertEquals(GameScreenState.OverResignLoss, stage.controller.game.viewState(now()).primary)
        assertFalse(stage.isSavedOffline)
        assertNull(stage.overModel.primary)
        stage.playAgain(BotGameView.Creating.Rematch)
        assertTrue(eventually { stage.exit != null })
        val next = assertNotNull(world.deviceGames.game((stage.exit as GameExit.Game).ref))
        assertEquals(Side.BLACK, next.human)
        assertTrue(world.api.sentTo("/api/games").isEmpty() && world.api.sentTo("complete").isEmpty())
    }

    @Test
    fun `an end that does not get through says so after four seconds`() = test {
        val world = world { null }
        val stage = device(world)
        stage.controller.resign()
        settle()
        assertFalse(stage.isSavedOffline)
        settle(4_100)
        assertTrue(stage.isSavedOffline)
    }

    @Test
    fun `an end that is saved brings its review`() = test {
        val world = world(
            answer = {
                when {
                    it.path.endsWith("complete") -> COMPLETED
                    it.path.endsWith("status") -> null
                    else -> fixtures(it)
                }
            },
        )
        val stage = device(world)
        stage.controller.resign()
        assertTrue(eventually { stage.completed != null })
        assertTrue(eventually { stage.review.facts?.status == AnalysisStatus.Queued })
        assertIs<GameOverModel.Primary.Analysing>(stage.overModel.primary)
        assertEquals(AppRoute.Review(stage.ref, source = "game_over"), stage.reviewRoute)
        // The next person on this phone.
        world.bots.forget()
        assertNull(stage.completed)
    }

    @Test
    fun `an answer that comes after a sign-out is not kept`() = test {
        lateinit var world: World
        world = world(
            answer = {
                if (it.path.endsWith("complete")) COMPLETED.also { world.auth.signOut() } else fixtures(it)
            },
        )
        val stage = device(world)
        stage.controller.resign()
        assertTrue(eventually { world.api.sentTo("complete").isNotEmpty() })
        settle(1_000)
        assertNull(stage.completed)
    }

    @Test
    fun `the way out of a game is in the menu, and the button says which one`() = test {
        val world = world()
        fun wayOut(state: GameScreenState): GameStage.Question? {
            val stage = world.stage(StillController(gameIn(state)!!), backgroundScope)
            return stage.wayOut(stage.controller.game.viewState(stage.controller.now))
        }
        assertEquals(GameStage.Question.Resign, wayOut(GameScreenState.YourMove))
        assertEquals(GameStage.Question.Resign, wayOut(GameScreenState.TheirMove))
        assertEquals(GameStage.Question.Abort, wayOut(GameScreenState.Abort))
        assertNull(wayOut(GameScreenState.Study))
        assertNull(wayOut(GameScreenState.Spectate))
        assertNull(wayOut(GameScreenState.OverResignWin))
        // Against the engine a game can be given up without a result until both have moved.
        val bot = device(world, "cmhhzd6ogh2vyuyd4dyi8mrq9")
        assertEquals(GameStage.Question.Abort, bot.wayOut(bot.controller.game.viewState(bot.controller.now)))
    }

    @Test
    fun `sounds only while the game is in sight`() = test {
        val world = world(ScriptedEngine("e7e5"))
        val device = world.deviceGames.start(INITIAL_FEN, Side.WHITE, 800, null)
        val now = { NOW + testScheduler.currentTime }
        val bot = assertNotNull(world.bots.open(device.toBotGame(), backgroundScope, now))
        val stage = GameStage.device(device.toBotGame(), bot, device.toSnapshot(null, now()), null, now, world.services, backgroundScope)
        stage.setInSight(true)
        settle()
        stage.controller.move(UciMove.parse("e2e4")!!)
        settle()
        assertEquals(listOf(SoundCue.Move), world.feedback.sounds)
        assertEquals("You: e4.", stage.spoken.text)
        stage.setInSight(false)
        settle(20_000)
        assertEquals(1, stage.plies)
        assertEquals(1, world.feedback.sounds.size)
    }

    @Test
    fun `messages leave after their time, a premove stays`() = test {
        val world = world()
        val illegal = StillController(gameIn(GameScreenState.Illegal)!!)
        world.stage(illegal, backgroundScope)
        settle()
        assertEquals(GameToastCode.Illegal, illegal.game.toast?.code)
        settle(6_100)
        assertNull(illegal.game.toast)

        val premove = StillController(gameIn(GameScreenState.Premove)!!)
        val stage = world.stage(premove, backgroundScope)
        settle(30_000)
        assertNotNull(premove.game.toast)
        stage.dismissMessage()
        assertNull(premove.game.premove)
    }

    @Test
    fun `after a game between people`() = test {
        val world = world()
        val stage = world.stage(StillController(gameIn(GameScreenState.OverResignWin)!!), backgroundScope)
        assertTrue(stage.canRematch)
        assertFalse(stage.canChallengeAgain)
        val state = stage.state
        val gone = state.copy(players = state.players.copy(b = state.players.b.copy(online = false)))
        val left = world.stage(StillController(clientGame(gone).copy(sawEnd = true)), backgroundScope)
        assertFalse(left.canRematch)
        assertTrue(left.canChallengeAgain)
        assertEquals("vera_b has left the game", left.rematchNote)
        val late = world.stage(StillController(clientGame(state).copy(sawEnd = true), now = NOW + 61_000), backgroundScope)
        assertFalse(late.canRematch)
        assertEquals("The rematch window has closed", late.rematchNote)
        val aborted = world.stage(StillController(gameIn(GameScreenState.OverAborted)!!), backgroundScope)
        assertFalse(aborted.canRematch || aborted.canChallengeAgain || aborted.canHaveReview)
        val watched = world.stage(StillController(gameIn(GameScreenState.OverSpectator)!!), backgroundScope)
        assertFalse(watched.canRematch || watched.canChallengeAgain || watched.canHaveReview)
    }

    @Test
    fun `a new challenge has the colours swapped`() = test {
        val world = world()
        val stage = world.stage(StillController(gameIn(GameScreenState.OverResignWin)!!), backgroundScope)
        stage.challengeAgain()
        assertTrue(eventually { stage.exit != null })
        val body = assertNotNull(world.api.sentTo("/api/challenges").single().body).jsonObject
        assertEquals("black", body.getValue("color").jsonPrimitive.content)
        assertEquals(stage.ref, body.getValue("rematchOf").jsonPrimitive.content)
        assertIs<AppRoute.ChallengeShare>((stage.exit as GameExit.Route).route)
    }

    @Test
    fun `reload is offered after twenty-five seconds without a connection`() = test {
        val world = world()
        val game = gameIn(GameScreenState.Reconnecting)!!
        val stage = world.stage(StillController(game), backgroundScope)
        assertFalse(stage.canReload)
    }

    @Test
    fun `opening a game`() = test {
        suspend fun phase(ref: String, scenario: String = "member-default", answer: suspend (ApiRequest<*>) -> JsonElement?): GameViewModel.Phase {
            val model = GameViewModel(ref, world(scenario = scenario, answer = answer).services)
            eventually { model.phase != GameViewModel.Phase.Loading }
            return model.phase
        }
        assertIs<GameViewModel.Phase.Open>(phase("cmf8klfshmvb3n26ffkbl678w") { fixtures(it) })
        assertIs<GameViewModel.Phase.Missing>(phase("cmf8klfshmvb3n26ffkbl678w") { refusal(404) })
        assertIs<GameViewModel.Phase.Missing>(phase("cmf8klfshmvb3n26ffkbl678w") { refusal(403) })
        assertEquals(
            GameViewModel.Phase.NeedsMembership(PaywallReason.TrialUsed),
            phase("cmf8klfshmvb3n26ffkbl678w") { noMembership() },
        )
        assertIs<GameViewModel.Phase.Gone>(phase("device-9") { null })
        val offline = assertIs<GameViewModel.Phase.Failed>(phase("cmf8klfshmvb3n26ffkbl678w") { null })
        assertEquals(ApiErrorCode.NETWORK, offline.error.code)
    }

    @Test
    fun `a bot game opens from the phone's copy without a network, a live game does not`() = test {
        val world = world { null }
        for ((ref, opens) in listOf("cmf8klfshmvb3n26ffkbl678w" to true, "cmtbait8rmurmdru1jnnrkb5e" to false)) {
            val path = "/api/games/$ref"
            world.api.saved[path] = fixtures(ApiRequest(HttpMethod.GET, path, JsonElement.serializer()))!!
            val model = GameViewModel(ref, world.services)
            eventually { model.phase != GameViewModel.Phase.Loading }
            assertEquals(opens, model.phase is GameViewModel.Phase.Open, ref)
        }
    }

    /** R22, from the Play hub to the end, with the app killed in the middle. */
    @Test
    fun `a game on this phone goes on after a restart of the app`() = test {
        val screens = ViewModelStore()
        suspend fun open(world: World, ref: String): GameStage {
            val model = GameViewModel(ref, world.services)
            screens.put("${screens.keys().size}", model)
            assertTrue(eventually { model.phase != GameViewModel.Phase.Loading })
            return assertIs<GameViewModel.Phase.Open>(model.phase).stage
        }
        try {
            val before = world(scenario = "non-member")
            val ref = before.deviceGames.start(INITIAL_FEN, Side.WHITE, 800, null).ref
            val stage = open(before, ref)
            stage.controller.move(UciMove.parse("e2e4")!!)
            assertTrue(eventually { stage.plies == 2 }, "no answer of the engine")

            // The app is killed: nobody is told, only the files stay.
            val after = world(scenario = "non-member")
            after.deviceGames.games += before.deviceGames.games
            assertEquals(ref, after.deviceGames.unfinished()?.ref)
            val again = open(after, ref)
            assertEquals(stage.state.moves, again.state.moves)
            assertFalse(again.isOnServer)
            again.controller.resign()
            assertTrue(eventually { ref !in after.deviceGames.games }, "a finished one stays")
            assertTrue(before.api.sent.isEmpty() && after.api.sent.isEmpty())
        } finally {
            screens.clear()
        }
    }

    @Test
    fun `leaving in time is all that is left of a finished stage`() = test {
        val world = world()
        val stage = device(world)
        advanceTimeBy(1_000)
        stage.close()
        assertEquals(0, world.engine.holds)
    }
}
