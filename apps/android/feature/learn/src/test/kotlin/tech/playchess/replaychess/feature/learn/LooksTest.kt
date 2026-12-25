package tech.playchess.replaychess.feature.learn

import android.graphics.Bitmap
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.GraphicsMode
import tech.playchess.replaychess.core.chess.lesson.LessonRun
import tech.playchess.replaychess.core.chess.train.DrillRun
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.CatalogApi
import tech.playchess.replaychess.core.data.api.LearnApi
import tech.playchess.replaychess.core.data.api.PlayersApi
import tech.playchess.replaychess.core.data.api.SupportApi
import tech.playchess.replaychess.core.data.model.EraKey
import tech.playchess.replaychess.core.data.model.LessonSaved
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.learn.drill.DrillActions
import tech.playchess.replaychess.feature.learn.drill.DrillPage
import tech.playchess.replaychess.feature.learn.drill.DrillState
import tech.playchess.replaychess.feature.learn.guides.LegendsGuidePage
import tech.playchess.replaychess.feature.learn.guides.LegendsGuideState
import tech.playchess.replaychess.feature.learn.guides.OpeningsGuideActions
import tech.playchess.replaychess.feature.learn.guides.OpeningsGuidePage
import tech.playchess.replaychess.feature.learn.legends.LegendActions
import tech.playchess.replaychess.feature.learn.legends.LegendPage
import tech.playchess.replaychess.feature.learn.legends.LegendState
import tech.playchess.replaychess.feature.learn.legends.LegendsPage
import tech.playchess.replaychess.feature.learn.legends.LegendsState
import tech.playchess.replaychess.feature.learn.lesson.LessonActions
import tech.playchess.replaychess.feature.learn.lesson.LessonCompleteActions
import tech.playchess.replaychess.feature.learn.lesson.LessonCompletePage
import tech.playchess.replaychess.feature.learn.lesson.LessonFinish
import tech.playchess.replaychess.feature.learn.lesson.LessonPage
import tech.playchess.replaychess.feature.learn.lesson.LessonState
import tech.playchess.replaychess.feature.learn.lesson.script
import tech.playchess.replaychess.feature.learn.openings.OpeningActions
import tech.playchess.replaychess.feature.learn.openings.OpeningPage
import tech.playchess.replaychess.feature.learn.openings.OpeningState
import tech.playchess.replaychess.feature.learn.openings.OpeningsActions
import tech.playchess.replaychess.feature.learn.openings.OpeningsPage
import tech.playchess.replaychess.feature.learn.openings.OpeningsState
import tech.playchess.replaychess.feature.learn.positions.PositionActions
import tech.playchess.replaychess.feature.learn.positions.PositionPage
import tech.playchess.replaychess.feature.learn.positions.PositionState
import tech.playchess.replaychess.feature.learn.positions.PositionsActions
import tech.playchess.replaychess.feature.learn.positions.PositionsPage
import tech.playchess.replaychess.feature.learn.positions.PositionsState
import tech.playchess.replaychess.feature.learn.search.SearchActions
import tech.playchess.replaychess.feature.learn.search.SearchPageContent
import tech.playchess.replaychess.feature.learn.search.SearchState
import tech.playchess.replaychess.feature.learn.support.EcoFamily
import tech.playchess.replaychess.feature.learn.support.Page
import tech.playchess.replaychess.feature.learn.support.Viewer
import tech.playchess.replaychess.feature.learn.support.Visitor
import java.time.Duration
import kotlin.test.assertNotNull

/**
 * Draws every state of every screen, on a small phone, a phone and a tablet, light and dark, and with the largest text. A
 * state that cannot be drawn fails. `./gradlew :feature:learn:recordRoborazziDebug` writes the pictures to `build/looks`.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LooksTest(private val form: String, private val name: String) {
    private enum class Form(val qualifiers: String, val isDark: Boolean = false, val fontScale: Float = 1f) {
        Phone("w411dp-h820dp-420dpi"),
        Dark("w411dp-h820dp-420dpi", isDark = true),
        Small("w360dp-h680dp-320dpi"),
        Tablet("w900dp-h1200dp-240dpi"),
        Large("w411dp-h820dp-420dpi", fontScale = 2f),
    }

    private val now = Form.valueOf(form)

    /** Before the activity of [compose] starts. */
    @get:Rule(order = 0)
    val screen = object : ExternalResource() {
        override fun before() = RuntimeEnvironment.setQualifiers("+${now.qualifiers}")
    }

    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun looks() {
        val screen = SCREENS.getValue(name)
        compose.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(
                LocalInspectionMode provides true,
                LocalDensity provides Density(density.density, now.fontScale),
            ) {
                RcTheme(dark = now.isDark) { Box(Modifier.fillMaxSize().background(RcTheme.colors.bg)) { screen() } }
            }
        }
        compose.mainClock.advanceTimeBy(2_000)
        val picture = generateSequence { picture() }.take(TRIES).firstOrNull { !it.isBlank() }
        assertNotNull(picture, "nothing is drawn").captureRoboImage("build/looks/${form.lowercase()}/$name.png")
    }

    /** The first ones can be blank: Robolectric does not always draw the first frame of a window. */
    private fun picture(): Bitmap {
        compose.runOnIdle { compose.activity.window.decorView.invalidate() }
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(50))
        return compose.onRoot().captureToImage().asAndroidBitmap()
    }

    private fun Bitmap.isBlank(): Boolean {
        val pixels = IntArray(width * height).also { getPixels(it, 0, width, 0, 0, width, height) }
        return pixels.all { it == pixels[0] }
    }

    companion object {
        private const val TRIES = 20
        private val api = FakeApi()

        private fun <T> page(request: ApiRequest<T>): Page<T> = runBlocking { api.send(request) }.let { Page(it.data, it.meta) }

        private fun <T> failed(error: ApiError): Page<T> = Page(error = error)

        private val offline = FakeApi.OFFLINE
        private val broken = FakeApi.BROKEN
        private val missing = ApiError(ApiErrorCode.NOT_FOUND, status = 404)

        private val member = Viewer(Visitor.Member)
        private val guest = Viewer(Visitor.Out)
        private val lapsed = Viewer(Visitor.Lapsed)

        private val legends = page(CatalogApi.legends(null))
        private val legend = page(CatalogApi.legend("paul-morphy", null))
        private val progress = page(LearnApi.progressOf("paul-morphy")).value!!.let { LegendState.progress(it, "paul-morphy") }
        private val positions = page(CatalogApi.positions("legend-practice"))
        private val position = page(CatalogApi.position("kasparov-topalov-1999", null))
        private val openings = page(CatalogApi.openings())
        private val opening = page(CatalogApi.opening("italian-game", null))
        private val lesson = page(LearnApi.lesson("morphy-opera-game")).value!!.lesson
        private val lessons = page(CatalogApi.lessons(null))
        private val line = DrillState.lineOf(opening.value!!)!!

        private fun legends(state: LegendsState, query: String = ""): @Composable () -> Unit = { LegendsPage(state, TextFieldState(query)) }

        private fun legend(state: LegendState): @Composable () -> Unit = { LegendPage(state, LegendActions()) }

        private fun positions(state: PositionsState): @Composable () -> Unit = { PositionsPage(state, PositionsActions()) }

        private fun position(state: PositionState): @Composable () -> Unit = { PositionPage(state, PositionActions()) }

        private fun openings(state: OpeningsState, query: String = ""): @Composable () -> Unit =
            { OpeningsPage(state, TextFieldState(query), OpeningsActions()) }

        private fun opening(state: OpeningState): @Composable () -> Unit = { OpeningPage(state, OpeningActions()) }

        private fun drill(state: DrillState): @Composable () -> Unit = { DrillPage(state, DrillActions()) }

        private fun lesson(state: LessonState): @Composable () -> Unit = { LessonPage(state, LessonActions()) }

        private fun search(state: SearchState, query: String = ""): @Composable () -> Unit =
            { SearchPageContent(state, TextFieldState(query), SearchActions()) }

        private fun finish(finish: LessonFinish): @Composable () -> Unit = { LessonCompletePage(finish, true, LessonCompleteActions()) }

        private val start = LessonRun.start(lesson.script(), "run", 0)

        /** The lesson at its first question. */
        private val question = generateSequence(start) { it.next(0) }.first { it.isGuessing }
        private val done = generateSequence(start) { if (it.isGuessing) it.show(0) else it.next(0) }.first { it.isCompleted }

        private val drillStart = DrillRun.start(line, 0)
        private val drillDone = generateSequence(drillStart) { run ->
            if (run.isPlayersTurn) run.play(line.steps[run.ply].uci, 0) else run.tick(0)
        }.first { it.isComplete }

        private const val NOW = FakeClock.START

        private val SCREENS: Map<String, @Composable () -> Unit> = mapOf(
            "legends" to legends(LegendsState(legends, member)),
            "legends-loading" to legends(LegendsState(viewer = member)),
            "legends-no-match" to legends(LegendsState(legends, member, "Zukertort"), "Zukertort"),
            "legends-era" to legends(LegendsState(legends, member, era = EraKey.Romantic)),
            "legends-offline-kept" to legends(LegendsState(legends.copy(error = offline), member)),
            "legends-offline" to legends(LegendsState(failed(offline), member)),
            "legends-error" to legends(LegendsState(failed(broken), member)),
            "legends-empty" to legends(LegendsState(Page(emptyList()), member)),
            "legend" to legend(LegendState(legend, member, progress)),
            "legend-guest" to legend(LegendState(legend, guest)),
            "legend-loading" to legend(LegendState(viewer = member)),
            "legend-missing" to legend(LegendState(failed(missing), member)),
            "legend-no-positions" to legend(LegendState(legend.copy(value = legend.value!!.copy(positions = emptyList(), lessons = emptyList())), member)),
            "positions" to positions(PositionsState(positions, member, now = NOW)),
            "positions-lapsed" to positions(PositionsState(positions, lapsed, setOf("sacrifice"), now = NOW)),
            "positions-no-match" to positions(PositionsState(positions, member, setOf("no-such-theme"), now = NOW)),
            "positions-loading" to positions(PositionsState(viewer = member, now = NOW)),
            "positions-offline-kept" to positions(PositionsState(positions.copy(error = offline), member, now = NOW)),
            "position" to position(PositionState(position, member, NOW)),
            "position-guest" to position(PositionState(position, guest, NOW)),
            "position-loading" to position(PositionState(viewer = member)),
            "position-missing" to position(PositionState(failed(missing), member)),
            "position-error" to position(PositionState(failed(broken), member)),
            "openings" to openings(OpeningsState(rows = openings.value!!, status = OpeningsState.Status.Browsing(3_149), isLoading = false)),
            "openings-family" to openings(
                OpeningsState(EcoFamily.C, page(CatalogApi.openings(family = "c")).value!!, OpeningsState.Status.Browsing(7), isLoading = false),
            ),
            "openings-search" to openings(
                OpeningsState(rows = page(CatalogApi.openings("italian")).value!!, status = OpeningsState.Status.Matches(1, false), isLoading = false),
                "italian",
            ),
            "openings-no-match" to openings(OpeningsState(status = OpeningsState.Status.NoMatch("zzz"), isLoading = false), "zzz"),
            "openings-search-failed" to openings(OpeningsState(status = OpeningsState.Status.SearchFailed(12), isLoading = false), "ital"),
            "openings-loading" to openings(OpeningsState()),
            "openings-error" to openings(OpeningsState(error = broken, isLoading = false)),
            "openings-more-failed" to openings(
                OpeningsState(rows = openings.value.take(3), status = OpeningsState.Status.Browsing(90), isLoading = false, hasMore = true, couldNotLoadMore = true),
            ),
            "opening" to opening(OpeningState(opening)),
            "opening-played" to opening(OpeningState(opening, ply = 5, isPlaying = true)),
            "opening-loading" to opening(OpeningState()),
            "opening-missing" to opening(OpeningState(failed(missing))),
            "drill" to drill(DrillState(opening, member, drillStart)),
            "drill-shown" to drill(DrillState(opening, member, drillStart.play("e2e4", 0).tick(0).showMove())),
            "drill-wrong" to drill(DrillState(opening, member, drillStart.play("d2d4", 0))),
            "drill-saved" to drill(DrillState(opening, member, drillDone, DrillState.Save.Saved("in 4 days"))),
            "drill-guest" to drill(DrillState(opening, guest, drillDone, DrillState.Save.NeedsMembership(Visitor.Out))),
            "drill-waiting" to drill(DrillState(opening, member, drillDone, DrillState.Save.Waiting)),
            "drill-loading" to drill(DrillState(viewer = member)),
            "drill-short" to drill(DrillState(opening, member)),
            "guide-legends" to { LegendsGuidePage(LegendsGuideState(legends, lessons, member)) },
            "guide-legends-offline" to { LegendsGuidePage(LegendsGuideState(failed(offline), failed(offline), member)) },
            "guide-openings" to { OpeningsGuidePage(opening, OpeningsGuideActions()) },
            "lesson" to lesson(LessonState(member, lesson, start)),
            "lesson-question" to lesson(LessonState(member, lesson, question.hint())),
            "lesson-wrong" to lesson(LessonState(member, lesson, question.move("a2a3", 0))),
            "lesson-answered" to lesson(LessonState(member, lesson, question.move("d1d7", 0))),
            "lesson-done" to lesson(LessonState(member, lesson, done)),
            "lesson-loading" to lesson(LessonState(member)),
            "lesson-members" to lesson(LessonState(lapsed, error = ApiError(ApiErrorCode.SUBSCRIPTION_REQUIRED, status = 402))),
            "lesson-offline" to lesson(LessonState(member, error = offline)),
            "lesson-complete" to finish(
                LessonFinish(
                    lesson,
                    done.results,
                    3,
                    LessonSaved(milestone = "first_lesson", next = tech.playchess.replaychess.core.data.model.NextLesson("b", "The Bishop on h3", "Shirov")),
                ),
            ),
            "lesson-complete-offline" to finish(LessonFinish(lesson, question.move("d1d7", 0).results)),
            "search" to search(SearchState()),
            "search-results" to search(
                SearchState(
                    SearchState.Content.Results(
                        page(SupportApi.search("morphy")).value!!.results,
                        page(PlayersApi.search("morphy")).value!!.items,
                    ),
                ),
                "morphy",
            ),
            "search-nothing" to search(SearchState(SearchState.Content.Nothing("zzz")), "zzz"),
            "search-failed" to search(SearchState(SearchState.Content.Failed(isOffline = true)), "morphy"),
        )

        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0} {1}")
        fun all(): List<Array<String>> = Form.entries.flatMap { form -> SCREENS.keys.map { arrayOf(form.name, it) } }
    }
}
