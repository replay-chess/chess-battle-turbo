package tech.playchess.replaychess.feature.train

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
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
import kotlinx.coroutines.test.TestScope
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.GraphicsMode
import tech.playchess.replaychess.core.data.model.RcJson
import tech.playchess.replaychess.core.data.model.Weakness
import tech.playchess.replaychess.core.data.model.WeaknessProgress
import tech.playchess.replaychess.core.data.model.WeaknessStatus
import tech.playchess.replaychess.core.data.model.WeaknessStep
import tech.playchess.replaychess.core.data.model.WeaknessStepState
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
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

/**
 * Every screen of this module with the recorded answers, in five looks. The pictures are only written by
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
                val today = kotlinx.coroutines.runBlocking { today() }
                StreakSheet(today.streak) {}
            }
        }
        shoot("streak")
    }

    @Test
    fun runner() = bench {
        show(this) { SessionScreen(SessionStart.Resume(DAILY), SessionViewModel(SessionStart.Resume(DAILY), SavedStateHandle(), kit, starter)) }
        shoot("runner-1")
        compose.onNodeWithTag("trainer-hint").performClick()
        shoot("runner-2-hint")
    }

    @Test
    fun themes() = bench {
        val start = SessionStart.Puzzles(pickTheme = true)
        show(this) { SessionScreen(start, SessionViewModel(start, SavedStateHandle(), kit, starter)) }
        shoot("themes")
    }

    @Test
    fun bank() = bench { scope ->
        val route = AppRoute.MistakeBank()
        show(this) { BankScreen(route, BankViewModel(route, api, session, analytics, clock, starter, events, scope)) }
        shoot("bank")
        compose.onNodeWithTag("bank-filter").performClick()
        shoot("bank-filter")
    }

    @Test
    fun emptyBank() = bench("empty") { scope ->
        val route = AppRoute.MistakeBank()
        show(this) { BankScreen(route, BankViewModel(route, api, session, analytics, clock, starter, events, scope)) }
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

    @Test
    fun earlyWeakness() = bench("empty") {
        session.state.value = SessionState.SignedOut
        show(this) { WeaknessScreen(AppRoute.WeaknessProfile(), weaknessModel()) }
        shoot("weakness-early")
    }

    @Test
    fun summary() = bench {
        kotlinx.coroutines.runBlocking {
            val summary = api.send(tech.playchess.replaychess.core.data.api.TrainApi.end(DAILY, tech.playchess.replaychess.core.data.model.EndReason.Done)).data
            api.keep(tech.playchess.replaychess.core.data.api.TrainApi.summary(DAILY), summary)
        }
        val route = AppRoute.SessionSummary(DAILY)
        show(this) { SummaryScreen(route, SummaryViewModel(route, api, outbox, analytics, haptics)) }
        shoot("summary")
        swipe("summary")
        shoot("summary-2")
    }
}
