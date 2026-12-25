package tech.playchess.replaychess.feature.train

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.lifecycle.SavedStateHandle
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.serialization.json.JsonElement
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowLooper
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.TrainApi
import tech.playchess.replaychess.core.data.model.EndReason
import tech.playchess.replaychess.core.data.model.Grade
import tech.playchess.replaychess.core.data.model.GradeCount
import tech.playchess.replaychess.core.data.model.ItemKind
import tech.playchess.replaychess.core.data.model.NewSession
import tech.playchess.replaychess.core.data.model.OpeningDrill
import tech.playchess.replaychess.core.data.model.OpeningPlies
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.SessionKind
import tech.playchess.replaychess.core.data.model.SessionMilestone
import tech.playchess.replaychess.core.data.model.SessionStats
import tech.playchess.replaychess.core.data.model.TrainSession
import tech.playchess.replaychess.core.data.model.Weakness
import tech.playchess.replaychess.core.data.model.WeaknessProgress
import tech.playchess.replaychess.core.data.model.WeaknessStatus
import tech.playchess.replaychess.core.data.model.WeaknessStep
import tech.playchess.replaychess.core.data.model.WeaknessStepState
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.route.SessionStart
import tech.playchess.replaychess.core.data.service.AppServices
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.SessionState
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.LocalRcTopBar
import tech.playchess.replaychess.core.designsystem.shell.RcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarState
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.user.UserEvent
import java.util.concurrent.TimeUnit
import kotlin.test.assertIs

/**
 * Every screen of this module with the recorded answers, in every look. The pictures are only written by
 * `recordRoborazziDebug`, to `build/pictures`; a plain test run still shows that nothing breaks at any size.
 */
@OptIn(ExperimentalRoborazziApi::class)
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PictureTest(private val look: Look) {
    enum class Look(val size: String, val isDark: Boolean = false, val text: Float = 1f) {
        Light("w411dp-h860dp"),
        Dark("w411dp-h860dp", isDark = true),
        Small("w360dp-h640dp"),
        Huge("w360dp-h740dp", text = 2f),
        Tablet("w840dp-h1180dp"),
        Sideways("w860dp-h411dp-land"),
        SmallSideways("w640dp-h360dp-land"),
    }

    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun looks() = Look.entries
    }

    @get:Rule
    val compose = createComposeRule()

    private fun show(bench: Bench, content: @Composable () -> Unit) {
        RuntimeEnvironment.setQualifiers("+${look.size}-xhdpi")
        RuntimeEnvironment.setFontScale(look.text)
        val realtime = mockk<Realtime> { every { status } returns MutableStateFlow(RealtimeStatus.Live) }
        val services = mockk<AppServices> {
            every { api } returns bench.api
            every { session } returns bench.session
            every { outbox } returns bench.outbox
            every { system } returns bench.system
            every { clock } returns bench.clock
            every { this@mockk.realtime } returns realtime
        }
        compose.setContent {
            RcTheme(dark = look.isDark) {
                val bar = remember { RcTopBarState() }
                CompositionLocalProvider(
                    LocalAppServices provides services,
                    LocalNavigator provides mockk<Navigator>(relaxed = true),
                    LocalRcOverlays provides mockk<RcOverlays>(relaxed = true),
                    LocalRcTopBar provides bar,
                ) {
                    Column(Modifier.fillMaxSize().background(RcTheme.colors.bg)) {
                        bar.title?.let { RcTopBar(title = it, leading = { RcBackButton("Train", {}) }) }
                        Box(Modifier.weight(1f)) { content() }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun shoot(name: String) {
        compose.waitForIdle()
        captureScreenRoboImage("build/pictures/$name-${look.name.lowercase()}.png")
    }

    private fun bench(scenario: String = "member-default", make: Bench.(CoroutineScope) -> Unit) =
        Bench(TestScope(), scenario).make(CoroutineScope(Dispatchers.Main))

    private fun Bench.weaknessModel(): WeaknessViewModel {
        val realtime = mockk<Realtime> { every { status } returns MutableStateFlow(RealtimeStatus.Live) }
        return WeaknessViewModel(api, session, analytics, clock, realtime, starter, events)
    }

    private fun swipe(tag: String) = compose.onNodeWithTag(tag).performTouchInput { swipeUp() }

    @Test
    fun hub() = bench {
        val model = HubViewModel(api, session, analytics, clock, starter, events)
        show(this) { HubScreen(model) }
        shoot("hub")
        swipe("hub")
        shoot("hub-2")
    }

    @Test
    fun streak() = bench {
        show(this) {
            Column(Modifier.background(RcTheme.colors.surface)) {
                val today = runBlocking { today() }
                StreakSheet(today.streak) {}
            }
        }
        shoot("streak")
    }

    private fun Bench.session(): SessionViewModel {
        val start = SessionStart.Resume(DAILY)
        val model = SessionViewModel(start, SavedStateHandle(), kit, starter)
        show(this) { SessionScreen(start, model) }
        return model
    }

    /** The time that the board takes for its answer. */
    private fun letItAnswer() {
        ShadowLooper.idleMainLooper(3, TimeUnit.SECONDS)
        compose.waitForIdle()
    }

    /** One right move after the other, with the answers of the board between them. */
    private fun solve(runner: Runner) {
        repeat(100) {
            val run = runner.state.value.run
            val state = checkNotNull(run.state)
            if (state.isGraded) return
            if (state.isPlayersTurn) runner.play(checkNotNull(UciMove.parse(checkNotNull(run.prepared).line[state.ply].uci)))
            letItAnswer()
        }
        error("not solved")
    }

    @Test
    fun runner() = bench {
        val runner = assertIs<SessionStage.Puzzles>(session().stage.value).runner
        shoot("runner-1")
        compose.onNodeWithTag("trainer-hint").performClick()
        shoot("runner-2-hint")
        runner.play(checkNotNull(UciMove.parse("c1b1")))
        shoot("runner-3-wrong")
        runner.tryAgain()
        solve(runner)
        shoot("runner-4-correct")
        repeat(40) {
            if (runner.state.value.isDone) return@repeat
            solve(runner)
            runBlocking { runner.grade(Grade.Good) }
            compose.waitForIdle()
        }
        shoot("runner-5-done")
    }

    @Test
    fun openings() = bench {
        api.answer = { request -> if (request.path.endsWith(DAILY)) linesOf(request) else null }
        val runner = assertIs<SessionStage.Openings>(session().stage.value).runner
        shoot("openings-1")
        runner.showMove()
        letItAnswer()
        shoot("openings-2-shown")
        listOf("e2e4", "g1f3", "f1c4").forEach {
            runner.play(checkNotNull(UciMove.parse(it)))
            letItAnswer()
        }
        shoot("openings-3-complete")
    }

    /** The recorded session as a session of two opening lines. */
    private fun Bench.linesOf(request: ApiRequest<*>): JsonElement {
        val drill = OpeningDrill(
            slug = "italian-game",
            eco = "C50",
            name = "Italian Game",
            startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            userColor = Side.WHITE,
            plies = OpeningPlies(uci = listOf("e2e4", "e7e5", "g1f3", "b8c6", "f1c4")),
            ideas = listOf("Take the centre.", null, "Attack the pawn on e5.", null, "The bishop looks at f7."),
            intro = "Quick development, and an eye on f7.",
        )
        api.answer = { null }
        val session = runBlocking { api.send(request) }.data as TrainSession
        val items = session.items.take(2).mapIndexed { i, it -> it.copy(kind = ItemKind.OpeningLine, cardRef = "o_test$i", opening = drill) }
        return RcJson.encodeToJsonElement(TrainSession.serializer(), session.copy(kind = SessionKind.Openings, items = items))
    }

    @Test
    fun failures() = bench {
        api.answer = { throw failure(ApiErrorCode.INTERNAL, status = 500) }
        session()
        shoot("runner-failed")
    }

    @Test
    fun gates() {
        val shown = mutableStateOf(PaywallReason.Required)
        bench {
            show(this) { GatePage(TrainPlace.Hub, shown.value) }
            shoot("gate-hub")
            shown.value = PaywallReason.PaymentFailed
            shoot("gate-payment")
        }
    }

    @Test
    fun themes() = bench {
        val start = SessionStart.Puzzles(pickTheme = true)
        val model = SessionViewModel(start, SavedStateHandle(), kit, starter)
        show(this) { SessionScreen(start, model) }
        shoot("themes")
    }

    @Test
    fun bank() = bench { scope ->
        val route = AppRoute.MistakeBank()
        val model = BankViewModel(route, api, session, analytics, clock, starter, events, scope)
        show(this) { BankScreen(route, model) }
        shoot("bank")
        compose.onNodeWithTag("bank-filter").performClick()
        shoot("bank-filter")
    }

    /** Too many starts: the time left stands beside the button. */
    @Test
    fun pause() = bench { scope ->
        api.answer = { if (it.path == "/api/train/sessions") throw failure(ApiErrorCode.RATE_LIMITED, retryAfter = 90, status = 429) else null }
        runBlocking { starter.start(NewSession.Daily()) {} }
        val route = AppRoute.MistakeBank()
        val model = BankViewModel(route, api, session, analytics, clock, starter, events, scope)
        val hub = HubViewModel(api, session, analytics, clock, starter, events)
        val showsHub = mutableStateOf(false)
        show(this) { if (showsHub.value) HubScreen(hub) else BankScreen(route, model) }
        shoot("bank-pause")
        showsHub.value = true
        shoot("hub-pause")
    }

    @Test
    fun emptyBank() = bench("empty") { scope ->
        val route = AppRoute.MistakeBank()
        val model = BankViewModel(route, api, session, analytics, clock, starter, events, scope)
        show(this) { BankScreen(route, model) }
        shoot("bank-empty")
    }

    @Test
    fun weakness() = bench {
        show(this) { WeaknessScreen(AppRoute.WeaknessProfile(), weaknessModel()) }
        shoot("weakness")
        compose.onNodeWithTag("weakness-tabs").performScrollTo()
        swipe("weakness")
        shoot("weakness-2")
        compose.onNodeWithText("Clock").performClick()
        shoot("weakness-3-clock")
        compose.onAllNodesWithTag("weakness-drill").onFirst().performScrollTo().performClick()
        shoot("weakness-4-drill")
    }

    @Test
    fun weaknessBuilding() = bench {
        val steps = listOf("Games imported", "Moves graded", "Patterns found", "Compared with players of your rating")
        api.answer = { request ->
            if (request.path == "/api/train/weakness") {
                val profile = Weakness(
                    status = WeaknessStatus.Computing,
                    progress = WeaknessProgress(
                        pct = 48,
                        etaSec = 240,
                        target = 20,
                        steps = steps.mapIndexed { i, label -> WeaknessStep(label = label, state = WeaknessStepState.entries[i.coerceAtMost(2)]) },
                    ),
                )
                RcJson.encodeToJsonElement(Weakness.serializer(), profile)
            } else {
                null
            }
        }
        compose.mainClock.autoAdvance = false
        show(this) { WeaknessScreen(AppRoute.WeaknessProfile(), weaknessModel()) }
        compose.mainClock.advanceTimeBy(1_000)
        captureScreenRoboImage("build/pictures/weakness-building-${look.name.lowercase()}.png")
    }

    /** The profile was made while the person looked. */
    @Test
    fun weaknessReady() = bench {
        val done = runBlocking { weakness() }.copy(version = 5, seenVersion = 4)
        var answer = done.copy(status = WeaknessStatus.Computing, progress = WeaknessProgress(pct = 96, target = 20))
        api.answer = { if (it.path == "/api/train/weakness") RcJson.encodeToJsonElement(Weakness.serializer(), answer) else null }
        show(this) { WeaknessScreen(AppRoute.WeaknessProfile(), weaknessModel()) }
        answer = done
        sentEvents.tryEmit(UserEvent.WeaknessReady("key"))
        shoot("weakness-ready")
    }

    @Test
    fun earlyWeakness() = bench("empty") {
        session.state.value = SessionState.SignedOut
        show(this) { WeaknessScreen(AppRoute.WeaknessProfile(), weaknessModel()) }
        shoot("weakness-early")
    }

    @Test
    fun summary() = bench {
        runBlocking {
            val summary = api.send(TrainApi.end(DAILY, EndReason.Done)).data
            api.keep(TrainApi.summary(DAILY), summary)
        }
        val route = AppRoute.SessionSummary(DAILY)
        val model = SummaryViewModel(route, api, outbox, analytics, haptics)
        show(this) { SummaryScreen(route, model) }
        shoot("summary")
        swipe("summary")
        shoot("summary-2")
    }

    /** The words and numbers of `sessionSummaryFixture("perfect")` in packages/contracts. */
    @Test
    fun perfectSummary() = bench {
        val recorded = runBlocking { api.send(TrainApi.end(DAILY, EndReason.Done)).data }
        val perfect = recorded.copy(
            variant = "perfect",
            title = "A perfect session.",
            subtitle = "5 of 5 on the first try. Forks just passed 70% mastery.",
            stats = SessionStats(solved = 5, total = 5, firstTry = 5),
            grades = listOf(
                GradeCount(Grade.Again, 0, "—"),
                GradeCount(Grade.Hard, 0, "—"),
                GradeCount(Grade.Good, 4, "4 days"),
                GradeCount(Grade.Easy, 1, "9 days"),
            ),
            milestone = SessionMilestone(kind = "theme", label = "Milestone · forks 70%"),
            graded = 5,
        )
        runBlocking { api.keep(TrainApi.summary(DAILY), perfect) }
        val route = AppRoute.SessionSummary(DAILY)
        val model = SummaryViewModel(route, api, outbox, analytics, haptics)
        show(this) { SummaryScreen(route, model) }
        shoot("summary-perfect")
    }
}
