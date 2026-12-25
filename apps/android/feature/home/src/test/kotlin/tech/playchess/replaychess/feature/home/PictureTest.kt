package tech.playchess.replaychess.feature.home

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import io.mockk.coEvery
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.GraphicsMode
import tech.playchess.replaychess.core.data.api.ApiClient
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.api.ApiException
import tech.playchess.replaychess.core.data.api.ApiRequest
import tech.playchess.replaychess.core.data.api.ApiResponse
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AnalysisProgress
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.ContinueKind
import tech.playchess.replaychess.core.data.model.HomeData
import tech.playchess.replaychess.core.data.model.HomeImport
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.service.AppServices
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.Outbox
import tech.playchess.replaychess.core.data.service.Realtime
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcOverlays
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.core.realtime.user.UserEvents

/**
 * Home with the recorded answers, in five looks. The pictures are only written by `recordRoborazziDebug`, to
 * `build/pictures`; a plain test run still shows that nothing breaks at any size.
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

    private fun shoot(name: String, home: HomeData?) {
        RuntimeEnvironment.setQualifiers("+${look.size}-xhdpi")
        RuntimeEnvironment.setFontScale(look.text)
        val answers = mockk<ApiClient> {
            coEvery { cached(any<ApiRequest<HomeData>>()) } returns null
            coEvery { send(any<ApiRequest<HomeData>>()) } answers {
                ApiResponse(home ?: throw ApiException(ApiError(ApiErrorCode.INTERNAL, status = 500)))
            }
        }
        val events = mockk<UserEvents> {
            every { this@mockk.events } returns MutableSharedFlow()
            every { resync } returns MutableSharedFlow()
        }
        val status = mockk<SystemStatus> { every { online } returns MutableStateFlow(true) }
        val waiting = mockk<Outbox> { every { results } returns MutableSharedFlow() }
        val live = mockk<Realtime> { every { this@mockk.status } returns MutableStateFlow(RealtimeStatus.Live) }
        val services = mockk<AppServices> {
            every { api } returns answers
            every { system } returns status
            every { outbox } returns waiting
            every { realtime } returns live
        }
        val model = HomeViewModel(answers, mockk(relaxed = true), mockk(relaxed = true), events)
        compose.setContent {
            RcTheme(dark = look.isDark) {
                CompositionLocalProvider(
                    LocalAppServices provides services,
                    LocalNavigator provides mockk<Navigator>(relaxed = true),
                    LocalRcOverlays provides mockk<RcOverlays>(relaxed = true),
                ) {
                    Box(Modifier.fillMaxSize().background(RcTheme.colors.bg)) { MemberHome(model) }
                }
            }
        }
        compose.waitForIdle()
        captureScreenRoboImage("build/pictures/$name-${look.name.lowercase()}.png")
        if (home == null) return
        compose.onNode(hasScrollAction()).performTouchInput { swipeUp() }
        compose.waitForIdle()
        captureScreenRoboImage("build/pictures/$name-2-${look.name.lowercase()}.png")
    }

    @Test
    fun member() = shoot("home", recordedHome())

    /** The first review waits for the server's engine while the games of an account come in. */
    @Test
    fun working() {
        val home = recordedHome()
        val next = checkNotNull(home.`continue`).copy(
            kind = ContinueKind.Analysing,
            analysis = AnalysisProgress(AnalysisStatus.Running, done = 13, total = 54),
        )
        shoot("home-working", home.copy(`continue` = next, import = HomeImport(AccountProvider.ChessCom, imported = 212, total = 480, etaSec = 130)))
    }

    @Test
    fun new() = shoot("home-new", recordedHome("empty"))

    @Test
    fun failed() = shoot("home-failed", null)
}
