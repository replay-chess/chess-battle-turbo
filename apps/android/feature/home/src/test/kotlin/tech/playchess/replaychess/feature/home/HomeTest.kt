package tech.playchess.replaychess.feature.home

import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.jsonObject
import org.junit.Test
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AnalysisProgress
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.ContinueKind
import tech.playchess.replaychess.core.data.model.GameResult
import tech.playchess.replaychess.core.data.model.HomeContinue
import tech.playchess.replaychess.core.data.model.HomeData
import tech.playchess.replaychess.core.data.model.HomeImport
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.service.Analytics
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.realtime.user.UserEvent
import tech.playchess.replaychess.core.realtime.user.UserEvents
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Home as the recorded answers have it. */
internal fun recordedHome(scenario: String = "member-default"): HomeData {
    val file = File(checkNotNull(System.getProperty("rc.repo")), "packages/native-fixtures/scenarios/$scenario/GET_api_home.json")
    val body = RcJson.parseToJsonElement(file.readText()).jsonObject.getValue("body").jsonObject
    return RcJson.decodeFromJsonElement(HomeData.serializer(), body.getValue("data"))
}

class HomeTest {
    private val member = recordedHome()
    private val new = recordedHome("empty")
    private val next = checkNotNull(member.`continue`)

    // The words

    @Test
    fun `the greeting and the pills`() {
        assertEquals("Good evening, knightowl_88.", HomeText.greeting(member))
        assertEquals(listOf("Rapid 1195", "13 games this week"), HomeText.pills(member))
        assertEquals(listOf("1 game this week"), HomeText.pills(member.copy(stats = member.stats.copy(gamesThisWeek = 1, ratingLabel = null))))
        assertEquals("Welcome, knightowl_88.", HomeText.greeting(new))
        assertTrue(HomeText.pills(new).isEmpty())
    }

    @Test
    fun `the sentence of the last game`() {
        val game = next.copy(openingName = "Two Knights Defence")
        assertEquals(
            "Two Knights Defence vs tal_fan_77 (1220). You lost on move 27. The coach found 3 moments; the first is on the board.",
            HomeText.sentence(game),
        )
        assertEquals("Your game vs tal_fan_77, before move 17. White to move.", HomeText.boardLabel(game))
        assertTrue(HomeText.sentence(game.copy(keyMomentCount = 1)).endsWith("The coach found 1 moment; it is on the board."))
        val drawn = game.copy(openingName = null, opponentRating = null, result = GameResult.Draw)
        assertTrue(HomeText.sentence(drawn).startsWith("Your game vs tal_fan_77. Drawn on move 27."))
        val clean = drawn.copy(kind = ContinueKind.Clean)
        assertTrue(HomeText.sentence(clean).endsWith("Clean game · accuracy 77."))
        assertTrue(HomeText.sentence(clean.copy(accuracy = null)).endsWith("Clean game."))
        assertEquals("A Clean Game" to "Open Review", HomeText.title(clean) to HomeText.button(clean))
        fun analysing(status: AnalysisStatus, done: Int, total: Int): HomeContinue =
            drawn.copy(kind = ContinueKind.Analysing, analysis = AnalysisProgress(status, done, total))
        assertTrue(HomeText.sentence(analysing(AnalysisStatus.Queued, 0, 38)).endsWith("Analysing · queued."))
        assertTrue(HomeText.sentence(analysing(AnalysisStatus.Running, 13, 37)).endsWith("Analysing · 7 of 19 moves."))
        assertEquals(1, HomeText.moves(AnalysisProgress(AnalysisStatus.Running, 0, 38))?.first)
    }

    @Test
    fun `the line of the Mistake Bank, first match wins`() {
        val bank = member.bank
        val theme = checkNotNull(bank.topTheme)
        assertEquals("Mistakes from your games land here as puzzles.", HomeText.bankLine(new))
        assertEquals("Nothing due. Next batch tomorrow at 04:00.", HomeText.bankLine(member.copy(bank = bank.copy(due = 0))))
        val soon = bank.copy(due = 0, nextBatch = bank.nextBatch?.copy(whenLabel = null))
        assertEquals("Nothing due. Next batch at 04:00.", HomeText.bankLine(member.copy(bank = soon)))
        assertEquals("Nothing due.", HomeText.bankLine(member.copy(bank = bank.copy(due = 0, nextBatch = null))))
        assertEquals("Missed threats is your top weakness (10 in bank).", HomeText.bankLine(member))
        val common = member.copy(bank = bank.copy(topTheme = theme.copy(source = "theme")))
        assertEquals("Missed threats is your most common mistake (10 in bank).", HomeText.bankLine(common))
        val phase = member.copy(bank = bank.copy(topTheme = theme.copy(source = "phase", label = "Middlegame", n = 1)))
        assertEquals("1 of your 81 bank positions is from the middlegame.", HomeText.bankLine(phase))
        assertEquals("81 positions in your bank.", HomeText.bankLine(member.copy(bank = bank.copy(topTheme = null))))
    }

    @Test
    fun `the button of the Mistake Bank`() {
        fun button(due: Int) = HomeText.bankButton(member.copy(bank = member.bank.copy(due = due)))
        assertEquals("How It Works", HomeText.bankButton(new))
        assertEquals(listOf("Open Mistake Bank", "Review 1 · About 1 min", "Review 10 · About 8 min"), listOf(0, 1, 10).map(::button))
    }

    @Test
    fun `the time an import takes`() {
        fun row(provider: AccountProvider, total: Int?, seconds: Int?) = HomeImport(provider, imported = 212, total = total, etaSec = seconds)
        assertEquals("Importing 212 / 480 games", HomeText.importTitle(row(AccountProvider.Lichess, 480, null)))
        assertEquals("Importing 212 games", HomeText.importTitle(row(AccountProvider.Lichess, null, null)))
        assertEquals(
            listOf("Chess.com", "Chess.com · less than a minute left", "Chess.com · about 2 min left", "Chess.com · about 2 h left"),
            listOf(null, 59, 130, 7300).map { HomeText.importNote(row(AccountProvider.ChessCom, 480, it)) },
        )
    }

    @Test
    fun `the week`() {
        assertEquals("13 games · 18 puzzles", HomeText.weekLine(member.week))
        assertEquals("Rapid 1210 → 1195 since Monday.", HomeText.weekNote(member))
        assertEquals("No games yet", HomeText.weekLine(new.week))
        assertEquals("Play once to start your streak.", HomeText.weekNote(new))
        assertEquals("1 game · 1 puzzle", HomeText.weekLine(member.week.copy(games = 1, puzzles = 1)))
    }

    // The events

    private fun progress(ref: String, done: Int) = UserEvent.AnalysisProgress(gameRef = ref, from = 0, gradedPlies = done, totalPlies = 54)

    @Test
    fun `analysis goes forward only, and only for the game on the card`() {
        val home = member.copy(`continue` = next.copy(kind = ContinueKind.Analysing, analysis = AnalysisProgress(AnalysisStatus.Queued, 0, 54)))
        assertEquals(home, home.withProgress(progress("cother", 20)))
        val later = home.withProgress(progress(next.gameRef, 20)).withProgress(progress(next.gameRef, 12))
        assertEquals(AnalysisProgress(AnalysisStatus.Running, 20, 54), later.`continue`?.analysis)
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `an import counts up and goes away, the due cards follow at once`() {
        Dispatchers.setMain(StandardTestDispatcher())
        try {
            runTest {
                val home = member.copy(import = HomeImport(AccountProvider.ChessCom, imported = 100, total = 480, etaSec = 90))
                val api = mockk<ApiClient> {
                    coEvery { cached(any<ApiRequest<HomeData>>()) } returns null
                    coEvery { send(any<ApiRequest<HomeData>>()) } returns ApiResponse(home)
                }
                val sent = MutableSharedFlow<UserEvent>(extraBufferCapacity = 8)
                val events = mockk<UserEvents> {
                    every { events } returns sent
                    every { resync } returns MutableSharedFlow()
                }
                val analytics = mockk<Analytics>(relaxed = true)
                val model = HomeViewModel(api, mockk<SessionStore>(relaxed = true), analytics, events)
                model.home.load()
                runCurrent()
                fun imported(provider: AccountProvider, count: Int) = UserEvent.ImportProgress(runRef = "r", provider = provider, imported = count, total = 480)
                sent.emit(imported(AccountProvider.ChessCom, 212))
                sent.emit(imported(AccountProvider.Lichess, 400))
                sent.emit(UserEvent.BankDueChanged(7))
                runCurrent()
                assertEquals(212, model.home.state.value.value?.import?.imported)
                assertEquals(7, model.home.state.value.value?.bank?.due)
                sent.emit(UserEvent.ImportFinished(runRef = "r", provider = AccountProvider.ChessCom))
                runCurrent()
                assertNull(model.home.state.value.value?.import)
                verify(exactly = 1) { analytics.track("home_viewed", any()) }
            }
        } finally {
            Dispatchers.resetMain()
        }
    }
}
