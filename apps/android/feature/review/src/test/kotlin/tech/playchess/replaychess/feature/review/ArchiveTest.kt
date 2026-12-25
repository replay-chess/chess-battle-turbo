package tech.playchess.replaychess.feature.review

import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.snapshots.Snapshot
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Rule
import org.junit.Test
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.GameOpponent
import tech.playchess.replaychess.core.data.model.GameRow
import tech.playchess.replaychess.core.data.model.ImportRun
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.route.GameResultFilter
import tech.playchess.replaychess.core.data.route.GameSource
import tech.playchess.replaychess.core.data.route.GamesFilter
import tech.playchess.replaychess.core.data.route.SpeedFilter
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.feature.review.archive.ArchiveModel
import tech.playchess.replaychess.feature.review.archive.ArchiveModel.More
import tech.playchess.replaychess.feature.review.archive.ArchiveText
import tech.playchess.replaychess.feature.review.archive.ArchiveText.Way
import tech.playchess.replaychess.feature.review.archive.chips
import tech.playchess.replaychess.feature.review.archive.searchOf
import tech.playchess.replaychess.feature.review.archive.toggle
import tech.playchess.replaychess.feature.review.archive.without
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** RV1: My Games. */
@OptIn(ExperimentalCoroutinesApi::class)
class ArchiveTest {
    @get:Rule
    val main = MainRule()

    private val api = FakeApi()
    private var session = FakeSession.of()
    private val news = FakeNews()

    private fun TestScope.model(filter: GamesFilter = GamesFilter()) =
        ArchiveModel(filter, api, session, FakeClock { testScheduler.currentTime }, news.news).also { settle() }

    private fun TestScope.settle() {
        runCurrent()
        Snapshot.sendApplyNotifications()
        runCurrent()
    }

    @Test
    fun `the games come with their counts, and more when the end is near`() = runTest {
        val model = model()
        assertEquals(ArchiveModel.Phase.Ready, model.phase)
        assertEquals(30, model.rows.size)
        assertEquals(listOf(null, GameSource.Replay, GameSource.ChessCom, GameSource.Lichess), model.tabs)
        assertEquals(listOf(52, 23, 21, 8), model.tabs!!.map(model::count))
        model.reached(3)
        settle()
        assertEquals(30, model.rows.size)
        model.reached(23)
        assertEquals(More.Loading, model.more)
        settle()
        assertTrue(model.rows.size > 30)
        assertEquals(model.rows.size, model.rows.distinctBy(GameRow::ref).size)
        assertEquals(More.None, model.more)
    }

    @Test
    fun `a page that fails can be asked for again`() = runTest {
        val model = model()
        api.problem = FakeApi.OFFLINE
        model.loadMore()
        settle()
        assertEquals(More.Failed, model.more)
        assertEquals(30, model.rows.size)
        api.problem = null
        model.loadMore()
        settle()
        assertEquals(More.None, model.more)
    }

    @Test
    fun `filters ask the server and can be taken away`() = runTest {
        val model = model()
        api.gate = CompletableDeferred()
        model.apply(GamesFilter(results = listOf(GameResultFilter.Loss)))
        settle()
        // The rows of before stay until the answer comes.
        assertTrue(model.isChanging)
        assertEquals(30, model.rows.size)
        api.gate?.complete(Unit)
        settle()
        assertFalse(model.isChanging)
        assertTrue("result=loss" in api.paths.last())
        assertEquals(setOf("Loss"), model.rows.map { it.result.name }.toSet())

        model.remove(model.filter.chips.single())
        settle()
        assertEquals(GamesFilter(), model.filter)
        assertEquals(30, model.rows.size)
        model.select(GameSource.Lichess)
        settle()
        assertTrue(api.paths.last().contains("lichess"))
        assertEquals(12, model(GamesFilter()).total(GamesFilter(results = listOf(GameResultFilter.Draw)))?.coerceAtMost(12) ?: 12)
    }

    @Test
    fun `the search waits for a pause in the typing`() = runTest {
        val model = model()
        val before = api.sent.size
        model.search.setTextAndPlaceCursorAtEnd("ta")
        settle()
        advanceTimeBy(100)
        model.search.setTextAndPlaceCursorAtEnd("tal")
        settle()
        assertEquals(before, api.sent.size)
        advanceTimeBy(251)
        settle()
        assertEquals(before + 1, api.sent.size)
        assertTrue("q=tal" in api.paths.last())
        model.clearSearch()
        settle()
        assertNull(model.filter.query)
        assertEquals(30, model.rows.size)
    }

    @Test
    fun `without a membership the gate stands there`() = runTest {
        api.problem = FakeApi.NO_MEMBER
        assertIs<ArchiveModel.Phase.Locked>(model().phase)
    }

    @Test
    fun `offline the last visit is shown, and without one the page says so`() = runTest {
        api.problem = FakeApi.OFFLINE
        val empty = model()
        assertIs<ArchiveModel.Phase.Failed>(empty.phase)
        api.keeps = true
        val kept = model()
        assertEquals(ArchiveModel.Phase.Ready, kept.phase)
        assertTrue(kept.isStale)
        api.problem = null
        empty.retry()
        assertEquals(ArchiveModel.Phase.Loading, empty.phase)
        kept.tryAgain()
        settle()
        assertEquals(ArchiveModel.Phase.Ready, empty.phase)
        assertFalse(kept.isStale)
    }

    @Test
    fun `the analysis of a game changes its row`() = runTest {
        val model = model()
        val ref = model.rows.first { it.analysisStatus == AnalysisStatus.Queued }.ref
        fun row() = model.rows.first { it.ref == ref }
        news.events.emit(UserEvent.AnalysisProgress(ref, 0, 5, 41))
        settle()
        assertEquals(AnalysisStatus.Running, row().analysisStatus)
        news.events.emit(UserEvent.AnalysisDone(ref, accuracy = 81, momentsCount = 2, headline = "Won a rook · move 9"))
        settle()
        assertEquals("Won a rook · move 9", ArchiveText.note(row()).text)
        news.events.emit(UserEvent.AnalysisFailed(ref))
        settle()
        assertEquals("Analysis paused", ArchiveText.note(row()).text)
    }

    @Test
    fun `many changes make one request in ten seconds, and the last one is not lost`() = runTest {
        model()
        val before = api.count("/api/me/games")
        repeat(3) {
            news.events.emit(UserEvent.GamesChanged())
            settle()
        }
        assertEquals(before + 1, api.count("/api/me/games"))
        advanceTimeBy(10_001)
        assertEquals(before + 2, api.count("/api/me/games"))
        advanceTimeBy(20_000)
        assertEquals(before + 2, api.count("/api/me/games"))
    }

    @Test
    fun `an import counts up in the banner`() = runTest {
        api.answers["/imports"] = { _, _ ->
            RcJson.parseToJsonElement("""{"runs":[{"ref":"run","provider":"chesscom","status":"running","imported":120,"total":480}]}""")
        }
        api.answers["/import/status"] = api.answers.getValue("/imports")
        val model = model(GamesFilter(source = GameSource.ChessCom))
        assertTrue(model.canImport && model.isSourceLinked)
        assertEquals(120, model.importing?.imported)
        news.events.emit(UserEvent.ImportProgress("run", AccountProvider.ChessCom, imported = 300))
        settle()
        assertEquals("Importing from Chess.com · 300 / 480", model.importing?.let(ArchiveText::importing))
    }

    @Test
    fun `it asks again when the screen comes back after a minute`() = runTest {
        val model = model()
        val before = api.count("/api/me/games")
        model.shown()
        settle()
        assertEquals(before, api.count("/api/me/games"))
        advanceTimeBy(60_001)
        model.shown()
        settle()
        assertEquals(before + 1, api.count("/api/me/games"))
        advanceUntilIdle()
    }

    // Words

    private val rows: List<GameRow> =
        RcJson.decodeFromJsonElement(kotlinx.serialization.builtins.ListSerializer(GameRow.serializer()), Fixtures().answer("GET", "/api/me/games").second.getValue("data"))

    @Test
    fun `a row says what is known about its game`() {
        val done = rows.first()
        assertEquals("Dropped a bishop · move 21", ArchiveText.note(done).text)
        assertEquals("Loss against tal_fan_77, 1220. Dropped a bishop, move 21. Dec 24. Rating minus 15", ArchiveText.spoken(done))
        assertEquals("Reviewed · accuracy 77", ArchiveText.note(done.copy(headline = null)).text)
        assertEquals("Reviewed", ArchiveText.note(done.copy(headline = null, accuracy = null)).text)
        assertEquals(
            listOf("Analysing", "Analysing", "Analysis paused", "Too short to review", "Not reviewed yet"),
            listOf(AnalysisStatus.Queued, AnalysisStatus.Running, AnalysisStatus.Failed, AnalysisStatus.Skipped, AnalysisStatus.None)
                .map { ArchiveText.note(done.copy(analysisStatus = it)).text },
        )
        assertTrue(ArchiveText.note(done.copy(analysisStatus = AnalysisStatus.Running)).isBusy)
        assertEquals(listOf("+8", "−15", "0", "—"), listOf(8, -15, 0, null).map(ArchiveText::delta))
        assertEquals("1500?", ArchiveText.rating(GameOpponent("a", 1500, provisional = true)))
    }

    @Test
    fun `an empty list says why and what helps`() {
        val nothing = ArchiveText.empty(GamesFilter(), isLinked = false, canImport = true)
        assertEquals(Triple("No games yet", Way.Play, Way.Import), Triple(nothing.title, nothing.way, nothing.other))
        assertNull(ArchiveText.empty(GamesFilter(), isLinked = false, canImport = false).other)
        assertEquals(Way.Link, ArchiveText.empty(GamesFilter(source = GameSource.Lichess), isLinked = false, canImport = true).way)
        assertNull(ArchiveText.empty(GamesFilter(source = GameSource.Lichess), isLinked = true, canImport = true).way)
        assertEquals(Way.Play, ArchiveText.empty(GamesFilter(source = GameSource.Replay), isLinked = false, canImport = true).way)
        val search = ArchiveText.empty(GamesFilter(query = "zz"), isLinked = false, canImport = true)
        assertEquals("No games match “zz”." to Way.ClearSearch, search.body to search.way)
        assertEquals(Way.ClearFilters, ArchiveText.empty(GamesFilter(query = "zz", withMoments = true), isLinked = false, canImport = true).way)
    }

    @Test
    fun `buttons and chips`() {
        assertEquals(listOf("Show Games", "Show 1 Game", "Show 24 Games"), listOf(null, 1, 24).map(ArchiveText::showButton))
        val run = ImportRun(ref = "r", provider = AccountProvider.Lichess, imported = 212, total = 480)
        assertEquals("Importing from Lichess · 212 / 480", ArchiveText.importing(run))
        assertEquals("Importing from Chess.com", ArchiveText.importing(run.copy(provider = AccountProvider.ChessCom, total = null)))
        val filter = GamesFilter(query = "tal", results = listOf(GameResultFilter.Win), withMoments = true).toggle(SpeedFilter.Rapid).toggle(SpeedFilter.Blitz)
        assertEquals(listOf("Wins", "Blitz", "Rapid", "With moments"), filter.chips.map { it.label })
        assertEquals(listOf(SpeedFilter.Blitz), filter.toggle(SpeedFilter.Rapid).speeds)
        assertEquals("tal", filter.chips.fold(filter) { rest, chip -> rest.without(chip) }.query)
        assertEquals(listOf(null, "ab", null), listOf(" a ", " ab ", "").map(::searchOf))
    }
}
