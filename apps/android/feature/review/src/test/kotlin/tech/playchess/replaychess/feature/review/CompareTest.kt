package tech.playchess.replaychess.feature.review

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Rule
import org.junit.Test
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.ExplanationSegment
import tech.playchess.replaychess.core.data.model.ExplanationVisual
import tech.playchess.replaychess.core.data.model.LegendComparison
import tech.playchess.replaychess.core.data.model.LegendExplanation
import tech.playchess.replaychess.core.data.model.LegendResult
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.VisualType
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.CompareTab
import tech.playchess.replaychess.core.data.route.PracticeStart
import tech.playchess.replaychess.core.designsystem.generated.RcHighlight
import tech.playchess.replaychess.core.designsystem.generated.RcMoveGrade
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.feature.review.compare.CompareModel
import tech.playchess.replaychess.feature.review.compare.CompareText
import tech.playchess.replaychess.feature.review.compare.NarrationBoard
import tech.playchess.replaychess.feature.review.compare.NarrationPlayer
import tech.playchess.replaychess.feature.review.compare.NarrationSound
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** RV8: the comparison with a legend and its narration. */
@OptIn(ExperimentalCoroutinesApi::class)
class CompareTest {
    @get:Rule
    val main = MainRule()

    private val api = FakeApi()
    private var session = FakeSession.of()
    private val senses = FakeSenses()
    private val news = FakeNews()

    private fun model(ref: String = SHIROV, tab: CompareTab? = null, ply: Int? = null) =
        CompareModel(AppRoute.LegendCompare(ref, tab, ply), api, session, senses, { FakeSound() }, news.news)

    private fun comparison(ref: String): LegendComparison =
        RcJson.decodeFromJsonElement(LegendComparison.serializer(), Fixtures().answer("GET", "/api/review/$ref/legend").second.getValue("data"))

    @Test
    fun `it opens at the split with both moves on the board`() = runTest {
        val model = model()
        assertEquals(CompareModel.Phase.Loading, model.phase)
        advanceUntilIdle()
        assertEquals(CompareModel.Phase.Ready, model.phase)
        assertEquals(0, model.position)
        assertTrue(model.isAtSplit)
        assertEquals("Start", model.positionLabel)
        val arrows = model.board!!.arrows
        assertEquals(listOf("a4a3", "f5h3"), arrows.map { it.from.name + it.to.name })
        assertEquals(BoardArrow.Paint.Custom(CompareModel.LegendArrow), arrows[1].paint)
        assertEquals(Side.BLACK, model.board!!.orientation)
        assertEquals(
            "Starting position. Black to move: you played 47…a3, Shirov played 47…Bh3. The grey arrow is the game’s move, the blue arrow Shirov’s.",
            model.boardLabel,
        )
        // The chances are there, so nobody asks for them.
        assertEquals(0, api.count("compute"))
    }

    @Test
    fun `stepping walks through the line and leaves the split`() = runTest {
        val model = model()
        advanceUntilIdle()
        model.show(1)
        assertEquals("Move 47…a3", model.positionLabel)
        assertFalse(model.isAtSplit)
        assertEquals(emptyList(), model.board!!.arrows)
        assertEquals("Position after 47…a3 in your line.", model.boardLabel)
        model.show(500)
        assertEquals(model.last, model.position)
        model.show(-3)
        assertEquals(0, model.position)
        assertEquals(3, senses.haptics.size)
    }

    @Test
    fun `a tab chooses whose moves are walked`() = runTest {
        val model = model()
        advanceUntilIdle()
        model.open(CompareTab.LegendMoves)
        assertEquals(CompareModel.LineSide.Legend, model.side)
        model.show(1)
        assertEquals("Move 47…Bh3", model.positionLabel)
        assertEquals("Position after 47…Bh3 in Shirov’s line.", model.boardLabel)
        // The legend's position is not one of the member's game: practice starts where the server says.
        assertEquals(PracticeStart.Game(SHIROV, 0), model.practice.start)
        model.open(CompareTab.Practice)
        assertEquals(CompareModel.LineSide.Legend, model.side)
        model.open(CompareTab.YourMoves)
        model.show(3)
        assertEquals(PracticeStart.Game(SHIROV, 3), model.practice.start)
        assertEquals("compare", model.practice.source)
    }

    @Test
    fun `without a split it opens at the end, or where the link says`() = runTest {
        val whole = model(MORPHY)
        val linked = model(MORPHY, ply = 4)
        advanceUntilIdle()
        assertEquals(whole.last, whole.position)
        assertNull(whole.split)
        assertEquals(4, linked.position)
        // After the last move there is nothing to practise.
        assertEquals(PracticeStart.Game(MORPHY, whole.last - 1), whole.practice.start)
    }

    @Test
    fun `the buttons follow the person and the analysis`() = runTest {
        val model = model()
        advanceUntilIdle()
        assertEquals(AppRoute.ReviewCoach(SHIROV, 0, source = "compare"), model.coach)
        assertTrue(model.canShare)

        session = FakeSession.of("non-member")
        val outsider = model()
        advanceUntilIdle()
        assertNull(outsider.coach)
        assertFalse(outsider.canShare)

        session = FakeSession.of()
        api.answers["legend"] = { _, data -> data.with("analysisStatus" to JsonPrimitive("running")) }
        val early = model()
        advanceUntilIdle()
        assertNull(early.coach)
        assertFalse(early.canShare)
    }

    @Test
    fun `missing chances are computed once, and come with an event`() = runTest {
        api.answers["/legend"] = { request, data ->
            if ("compute" in request.path) {
                data
            } else {
                data.with("evalAtDivergence" to JsonNull, "status" to JsonPrimitive("facts_ready"))
            }
        }
        val model = model()
        advanceUntilIdle()
        assertEquals(1, api.count("compute"))
        assertEquals(CompareText.Chances("Working out the win chances after the split…", isPending = true), CompareText.chances(model.compare!!))

        api.answers.clear()
        news.events.emit(UserEvent.CompareReady("another"))
        news.events.emit(UserEvent.CompareReady(SHIROV))
        advanceUntilIdle()
        assertEquals("Win chances after the split: you 71% · Shirov 69%", CompareText.chances(model.compare!!)?.text)
        assertEquals(1, api.count("compute"))
        assertEquals(2, api.count("GET"))
    }

    @Test
    fun `every problem has its page, and trying again helps`() = runTest {
        api.problem = FakeApi.NO_MEMBER
        assertIs<CompareModel.Phase.Locked>(model().also { advanceUntilIdle() }.phase)
        api.problem = FakeApi.NOT_FOUND
        assertEquals(CompareModel.Phase.Missing, model().also { advanceUntilIdle() }.phase)
        api.problem = FakeApi.OFFLINE
        val model = model()
        advanceUntilIdle()
        assertIs<CompareModel.Phase.Failed>(model.phase)
        api.problem = null
        model.tryAgain()
        assertEquals(CompareModel.Phase.Loading, model.phase)
        advanceUntilIdle()
        assertEquals(CompareModel.Phase.Ready, model.phase)
        // What is there stays when the network goes.
        api.problem = FakeApi.OFFLINE
        news.resync.emit(Unit)
        advanceUntilIdle()
        assertEquals(CompareModel.Phase.Ready, model.phase)
    }

    @Test
    fun `offline it shows what the phone kept`() = runTest {
        api.keeps = true
        api.problem = FakeApi.OFFLINE
        val model = model()
        advanceUntilIdle()
        assertEquals(CompareModel.Phase.Ready, model.phase)
    }

    @Test
    fun `the words name the legend and the split`() {
        val split = comparison(SHIROV)
        assertEquals("You left Shirov’s path on 47…a3. Shirov won this; you won.", CompareText.yourMoves(split))
        assertEquals("Shirov won in 53 moves. Shirov’s moves are in blue.", CompareText.legendMoves(split))
        assertEquals("Play on from move 47 against the engine and try Shirov’s move yourself.", CompareText.practice(split))
        assertEquals("Shirov’s Moves", CompareText.title(CompareTab.LegendMoves, "Shirov"))
        assertEquals("Shirov lost in 1 move. Shirov’s moves are in blue.", CompareText.legendMoves(split.copy(legendResult = LegendResult.WhiteWon, legendTotalMoves = 1)))
        assertEquals("Shirov drew this game. Shirov’s moves are in blue.", CompareText.legendMoves(split.copy(legendResult = LegendResult.Draw, legendTotalMoves = null)))

        val whole = comparison(MORPHY)
        assertNull(CompareText.chances(whole))
        assertEquals("You found every one of Morphy’s moves from move 10. Morphy won this; you won.", CompareText.yourMoves(whole))
        assertTrue(CompareText.practice(whole).endsWith("against the engine."))
        // The opponent left the path: there are no chances to compare.
        assertNull(CompareText.chances(comparison(FISCHER)))
    }

    // The narration

    private val story = LegendExplanation(
        fen = INITIAL_FEN,
        segments = listOf(
            ExplanationSegment(
                listOf(ExplanationVisual(VisualType.Highlight, squares = listOf("e4", "d4"), color = "green"), ExplanationVisual(VisualType.ShowMove, san = "e4")),
                "White takes the centre.", 0.0, 4.0,
            ),
            ExplanationSegment(
                listOf(
                    ExplanationVisual(VisualType.ClearVisuals),
                    ExplanationVisual(VisualType.ShowMove, san = "e7e5", triggerTime = 5.0),
                    ExplanationVisual(VisualType.Arrow, from = "g1", to = "f3", color = "red", triggerTime = 6.0),
                    ExplanationVisual(VisualType.Annotate, square = "e5", symbol = "!", triggerTime = 6.5),
                    ExplanationVisual(VisualType.ShowEvalBar, score = 30.0, description = "Equal", triggerTime = 7.0),
                ),
                "Black answers.", 4.0, 8.0,
            ),
            ExplanationSegment(listOf(ExplanationVisual(VisualType.UndoMoves, count = 1.0)), "Back once.", 8.0, 9.0),
            ExplanationSegment(listOf(ExplanationVisual(VisualType.ResetBoard)), "From the start.", 9.0, 10.0),
        ),
    )

    @Test
    fun `the board of a narration follows its cues`() {
        val first = NarrationBoard.at(story, 0, null)!!
        assertEquals("e2e4", first.lastMove?.uci)
        assertEquals(setOf(RcHighlight.Green), first.highlights.values.toSet())
        assertEquals(2, first.highlights.size)

        val early = NarrationBoard.at(story, 1, 4.5)!!
        assertEquals(emptyMap(), early.highlights)
        assertEquals(first.fen, early.fen)

        val whole = NarrationBoard.at(story, 1, null)!!
        assertEquals("e7e5", whole.lastMove?.uci)
        assertEquals("g1f3", whole.arrows.single().let { it.from.name + it.to.name })
        assertEquals(listOf(RcMoveGrade.Great), whole.badges.values.toList())
        assertEquals("Equal", whole.evaluation?.words)

        assertEquals(first.fen, NarrationBoard.at(story, 2, null)!!.fen)
        assertEquals(INITIAL_FEN, NarrationBoard.at(story, 3, null)!!.fen)
        assertNull(NarrationBoard.at(story.copy(fen = "nothing"), 0, null))
        assertEquals(1, NarrationBoard.segmentAt(story, 4.0))
    }

    @Test
    fun `the narration plays, pauses, changes its speed and ends`() = runTest {
        val sound = FakeSound()
        val player = NarrationPlayer(story, this) { sound }
        player.toggle()
        runCurrent()
        assertTrue(player.isPlaying && player.isLoading)
        sound.state = NarrationSound.State.Playing
        sound.position = 5.0
        advanceTimeBy(101)
        assertFalse(player.isLoading)
        assertEquals(1, player.segment)
        assertEquals("e7e5", player.board?.lastMove?.uci)
        player.nextRate()
        assertEquals(1.5f, sound.rate)
        assertEquals("1.5×", NarrationPlayer.rateLabel(player.rate))
        player.nextRate()
        assertEquals("0.75×", NarrationPlayer.rateLabel(player.rate))
        // A tap on a sentence while it plays goes on from there.
        player.open(2)
        assertEquals(8.0, sound.position)
        player.toggle()
        assertFalse(player.isPlaying)
        assertEquals(NarrationSound.State.Paused, sound.state)

        player.toggle()
        sound.state = NarrationSound.State.Ended
        runCurrent()
        assertFalse(player.isPlaying)
        assertEquals(10.0, player.time)
        assertEquals("0:10", NarrationPlayer.clock(player.time))
    }

    @Test
    fun `another sound pauses it, and a broken recording leaves the text`() = runTest {
        val sound = FakeSound()
        val player = NarrationPlayer(story, this) { sound }
        player.toggle()
        runCurrent()
        sound.state = NarrationSound.State.Paused
        advanceTimeBy(101)
        assertFalse(player.isPlaying)
        assertTrue(player.hasAudio)

        player.toggle()
        runCurrent()
        sound.state = NarrationSound.State.Failed
        advanceTimeBy(101)
        assertTrue(player.hasFailed)
        assertFalse(player.hasAudio)
        assertTrue(sound.isClosed)
        player.open(1)
        assertEquals("e7e5", player.board?.lastMove?.uci)
        player.leave()
        assertNull(player.board)
    }

    @Test
    fun `the narration of a position moves the board of the page, until a step of the person`() = runTest {
        val text = RcJson.encodeToJsonElement(LegendExplanation.serializer(), story).jsonObject
        api.answers["legend"] = { _, data -> data.with("explanation" to text, "audioUrl" to JsonPrimitive("https://example.test/a.mp3")) }
        val model = model()
        advanceUntilIdle()
        val narration = assertNotNull(model.narration)
        assertTrue(narration.hasAudio)
        narration.open(1)
        assertTrue(model.isNarrated)
        assertEquals("e7e5", model.board?.lastMove?.uci)
        model.show(1)
        assertFalse(model.isNarrated)
        assertEquals("a4a3", model.board?.lastMove?.uci)
    }

    private class FakeSound : NarrationSound {
        override var state = NarrationSound.State.Waiting
        override var position = 0.0
        var rate = 1f
        var isClosed = false

        override fun play(rate: Float) {
            this.rate = rate
            if (state == NarrationSound.State.Paused) state = NarrationSound.State.Waiting
        }

        override fun pause() {
            state = NarrationSound.State.Paused
        }

        override fun seek(seconds: Double) {
            position = seconds
        }

        override fun close() {
            isClosed = true
        }
    }

    private companion object {
        /** The member left the path at once. */
        const val SHIROV = "cmsqtlqeieei16pu8kvr3jkcd"

        /** The member found every move. */
        const val MORPHY = "cmdnk5hnq6zxd3ybns8ju1u76"

        /** The opponent left the path. */
        const val FISCHER = "cmy5zdy7xl5f7lgyaj7a71j4l"
    }
}
