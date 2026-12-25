package tech.playchess.replaychess.feature.review

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import tech.playchess.replaychess.core.chess.practice.PracticeGame
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Move
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.AiPermission
import tech.playchess.replaychess.core.data.model.AiPreferences
import tech.playchess.replaychess.core.data.model.HintQuestion
import tech.playchess.replaychess.core.data.model.Preferences
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.PracticeStart
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.feature.review.practice.PracticeModel
import tech.playchess.replaychess.feature.review.practice.PracticeSession
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** RV11: a position played on against the engine. */
@OptIn(ExperimentalCoroutinesApi::class)
class PracticeTest {
    @get:Rule
    val main = MainRule()

    private val changes = mutableListOf<Move?>()

    private fun TestScope.session(
        engine: FakeEngine,
        human: Side = Side.WHITE,
        fen: String = INITIAL_FEN,
        coach: (suspend (HintQuestion) -> String?)? = null,
    ) = PracticeSession(PracticeGame.start(fen, human)!!, "game", 1400, engine, this, coach, { 0.0 }) { _, move -> changes += move }

    @Test
    fun `the engine answers after a short pause`() = runTest {
        val engine = FakeEngine("e7e5")
        val session = session(engine)
        assertEquals("Starting the engine", session.status)
        assertEquals("Waiting for the engine", session.memberNote)
        assertFalse(session.canPlay)
        session.start()
        runCurrent()
        assertEquals("Engine ready · your move as White", session.status)
        assertEquals("Engine 1400 plays Black. Untimed and unrated; take back as often as you like.", session.intro)
        assertEquals("Practice board. Start position. White to move. Your move.", session.boardLabel)

        session.play("e2e5")
        assertEquals(0, session.game.line.size)
        session.play("e2e4")
        assertTrue(session.isThinking)
        assertEquals("Thinking" to "Engine to move", session.engineNote to session.memberNote)
        assertEquals("Engine thinking…", session.status)
        // The search takes 100 ms, the engine moves after 450.
        advanceTimeBy(440)
        assertEquals(1, session.game.line.size)
        advanceTimeBy(20)
        assertEquals(listOf("e4", "e5"), session.game.line.sans)
        assertEquals("Your move", session.memberNote)
        assertEquals(listOf("e4", "e5"), changes.map { it?.san })
        assertEquals("Practice board. Position after 1…e5. White to move. Your move.", session.boardLabel)
        session.stop()
    }

    @Test
    fun `the engine moves first when it is its turn`() = runTest {
        val session = session(FakeEngine("d2d4"), human = Side.BLACK)
        assertEquals("Engine 1400 plays White. The engine moves first.", session.intro)
        session.start()
        advanceUntilIdle()
        assertEquals(listOf("d4"), session.game.line.sans)
        // Its first move belongs to the position.
        assertFalse(session.canTakeBack)
        session.stop()
    }

    @Test
    fun `take back and reset stop the engine`() = runTest {
        val engine = FakeEngine("e7e5", "c7c5")
        val session = session(engine)
        session.start()
        runCurrent()
        session.play("e2e4")
        advanceTimeBy(50)
        session.takeBack()
        assertFalse(session.isThinking)
        advanceUntilIdle()
        assertEquals(0, session.game.line.size)
        assertTrue(session.canPlay)

        session.play("d2d4")
        advanceUntilIdle()
        assertEquals(2, session.game.line.size)
        session.takeBack()
        assertEquals(0, session.game.line.size)
        session.play("d2d4")
        session.reset()
        advanceUntilIdle()
        assertEquals(0, session.game.line.size)
        assertFalse(session.canReset)
        session.stop()
    }

    @Test
    fun `an earlier move can be looked at, and the engine waits`() = runTest {
        val session = session(FakeEngine("e7e5", "b8c6"))
        session.start()
        runCurrent()
        session.play("e2e4")
        advanceUntilIdle()
        session.view(1)
        assertEquals("Viewing an earlier move. Play from the live position.", session.status)
        assertEquals("Viewing", session.memberNote)
        assertEquals(listOf("e4"), session.shown.sans)
        assertFalse(session.canPlay || session.canTakeBack)
        session.view(2)
        assertNull(session.viewed)
        assertTrue(session.canPlay)
        session.play("g1f3")
        session.view(0)
        assertFalse(session.isThinking)
        advanceUntilIdle()
        assertEquals(3, session.game.line.size)
        session.view(3)
        advanceUntilIdle()
        assertEquals(4, session.game.line.size)
        session.stop()
    }

    @Test
    fun `a hint names the piece first and then draws the move`() = runTest {
        val engine = FakeEngine("e2e4", "e7e5")
        val session = session(engine)
        session.start()
        runCurrent()
        session.showHint()
        assertTrue(session.isSearching)
        assertFalse(session.canHint)
        advanceUntilIdle()
        assertEquals("Hint: look at your pawn on e2.", session.hint?.text)
        assertNull(session.hint?.arrow)
        session.showHint()
        assertEquals("Hint: look at your pawn on e2. The arrow shows where it goes.", session.hint?.text)
        assertEquals("e4", session.hint?.arrow?.to?.name)
        assertEquals(1, engine.asked.size)
        assertFalse(session.canHint)
        session.play("e2e4")
        assertNull(session.hint)
        advanceUntilIdle()
        assertTrue(session.canHint)
        session.stop()
    }

    @Test
    fun `the coach's words take the place of the plain ones`() = runTest {
        val asked = mutableListOf<HintQuestion>()
        val session = session(FakeEngine("e2e4"), coach = { asked += it; if (it.level == 1) "Think about the centre." else null })
        session.start()
        runCurrent()
        session.showHint()
        advanceTimeBy(101)
        assertEquals("Think about the centre.", session.hint?.text)
        session.showHint()
        advanceUntilIdle()
        // Without an answer the words of the phone stay.
        assertEquals("e4 is the engine’s move here.", session.hint?.text)
        assertNotNull(session.hint?.arrow)
        assertEquals(listOf(1, 2), asked.map { it.level })
        assertEquals("e2e4", asked[0].bestUci)
        session.stop()
    }

    @Test
    fun `an engine that fails can be tried again`() = runTest {
        val engine = FakeEngine("e7e5").apply { isBroken = true }
        val session = session(engine)
        session.start()
        runCurrent()
        assertTrue(session.hasFailed)
        assertEquals("Engine didn’t start." to "Not started", session.status to session.engineNote)
        engine.isBroken = false
        session.retry()
        runCurrent()
        assertTrue(session.canPlay)

        engine.isBroken = true
        session.play("e2e4")
        advanceUntilIdle()
        assertTrue(session.hasFailed)
        engine.isBroken = false
        session.retry()
        advanceUntilIdle()
        assertEquals(2, session.game.line.size)
        session.stop()
    }

    @Test
    fun `the engine rests while nobody looks`() = runTest {
        val engine = FakeEngine("e7e5")
        val session = session(engine)
        session.start()
        session.start()
        runCurrent()
        assertEquals(1, engine.holds)
        session.play("e2e4")
        advanceTimeBy(50)
        session.stop()
        assertEquals(0, engine.holds)
        advanceUntilIdle()
        assertEquals(1, session.game.line.size)
        session.start()
        advanceUntilIdle()
        assertEquals(2, session.game.line.size)
        session.stop()
    }

    @Test
    fun `the game ends on the board`() = runTest {
        val session = session(FakeEngine("e7e5", "b8c6", "g8f6"))
        session.start()
        runCurrent()
        for (move in listOf("e2e4", "d1h5", "f1c4", "h5f7")) {
            session.play(move)
            advanceUntilIdle()
        }
        assertEquals("Checkmate · you won", session.game.resultText)
        assertNull(session.status)
        assertEquals("Game over", session.memberNote)
        assertFalse(session.canPlay || session.canHint)
        assertTrue(session.canTakeBack)
        session.stop()
    }

    // The screen's model

    private val api = FakeApi()
    private val senses = FakeSenses()
    private val files = FakeFiles()

    private fun TestScope.model(
        start: PracticeStart = PracticeStart.Fen("4k3/8/4K3/4P3/8/8/8/8 w - - 0 1"),
        engine: FakeEngine = FakeEngine("e8d8"),
        prefs: Preferences = Preferences(),
    ) = PracticeModel(AppRoute.Practice(start), api, FakeSession.of(), FakePrefs(prefs), { engine }, files, senses, senses, this)

    @Test
    fun `the game is kept on the phone for the next visit`() = runTest {
        val model = model()
        assertEquals(PracticeModel.Phase.Loading, model.phase)
        advanceUntilIdle()
        val ready = assertIs<PracticeModel.Phase.Ready>(model.phase)
        assertEquals("Practice", ready.context.title)
        ready.session.start()
        runCurrent()
        ready.session.play("e6d6")
        advanceUntilIdle()
        ready.session.stop()
        assertEquals(listOf(SoundCue.Move, SoundCue.Move), senses.sounds)
        assertEquals(setOf("practice-4k3-8-4K3-4P3-8-8-8-8-w-----0-1"), files.files.keys)

        val again = model()
        advanceUntilIdle()
        val session = assertIs<PracticeModel.Phase.Ready>(again.phase).session
        assertEquals(listOf("Kd6", "Kd8"), session.game.line.sans)
        session.reset()
        advanceUntilIdle()
        assertTrue(files.files.isEmpty())
    }

    @Test
    fun `it starts from a game or a position, and turns the board`() = runTest {
        val game = model(PracticeStart.Game("cmuiis3aktoq8d299j90i4r67", 32))
        val position = model(PracticeStart.Position("cmsidv4dxu73xdgg6vvvo0q1z"))
        advanceUntilIdle()
        assertEquals("GET /api/practice/context?game=cmuiis3aktoq8d299j90i4r67&ply=32", api.paths[0])
        assertEquals("GET /api/practice/context?position=cmsidv4dxu73xdgg6vvvo0q1z", api.paths[1])
        assertEquals("cmuiis3aktoq8d299j90i4r67", game.gameRef)
        assertNull(position.gameRef)
        val session = assertIs<PracticeModel.Phase.Ready>(game.phase).session
        assertEquals(Side.WHITE, game.orientation(session))
        game.flip()
        assertEquals(Side.BLACK, game.orientation(session))
    }

    @Test
    fun `the coach gets nothing before the person allowed it`() = runTest {
        suspend fun hint(prefs: Preferences): String {
            val model = model(prefs = prefs, engine = FakeEngine("e6d6", "e6d6"))
            advanceUntilIdle()
            val session = assertIs<PracticeModel.Phase.Ready>(model.phase).session
            session.start()
            advanceUntilIdle()
            session.showHint()
            advanceUntilIdle()
            session.stop()
            return assertNotNull(session.hint).text
        }
        assertTrue(hint(Preferences()).isNotEmpty())
        assertEquals(0, api.count("/coach/hint"))
        val words = hint(Preferences(ai = AiPreferences(AiPermission.Allowed, AiPreferences.CURRENT_VERSION)))
        assertEquals(1, api.count("/coach/hint"))
        assertTrue(words.isNotEmpty())
    }

    @Test
    fun `every problem has its page`() = runTest {
        fun phase(error: ApiError): PracticeModel.Phase {
            api.problem = error
            return model().also { advanceUntilIdle() }.phase
        }
        assertEquals(PracticeModel.Phase.Missing, phase(FakeApi.NOT_FOUND))
        assertEquals(PracticeModel.Phase.Missing, phase(FakeApi.CONFLICT))
        assertEquals(PracticeModel.Phase.Illegal, phase(ApiError(ApiErrorCode.ILLEGAL_POSITION, status = 422)))
        assertIs<PracticeModel.Phase.Locked>(phase(FakeApi.NO_MEMBER))
        assertIs<PracticeModel.Phase.Failed>(phase(FakeApi.OFFLINE))
        // The engine needs no network: a position from an earlier visit opens again.
        api.keeps = true
        assertIs<PracticeModel.Phase.Ready>(phase(FakeApi.OFFLINE))
    }
}
