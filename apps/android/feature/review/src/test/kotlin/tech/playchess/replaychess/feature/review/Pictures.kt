package tech.playchess.replaychess.feature.review

import android.graphics.Bitmap
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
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
import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import org.junit.Rule
import org.junit.rules.ExternalResource
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.nav.Navigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.PaywallReason
import tech.playchess.replaychess.core.data.service.AppServices
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.SessionStore
import tech.playchess.replaychess.core.data.service.SystemStatus
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcDialog
import tech.playchess.replaychess.core.designsystem.shell.RcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import java.time.Duration
import kotlin.test.assertNotNull

/** The windows the screens are drawn in. The last one is the largest text of the system's settings. */
internal enum class Form(val width: Int, val height: Int, val dpi: Int, val isDark: Boolean = false, val fontScale: Float = 1f) {
    Phone(411, 891, 420),
    Dark(411, 891, 420, isDark = true),
    Small(360, 640, 320),
    Tablet(800, 1280, 240),
    Side(1280, 800, 240, isDark = true),
    Large(360, 740, 320, fontScale = 2f),
}

/** The services a screen takes from the shell. */
internal fun fakeServices(
    session: SessionStore,
    isOnline: Boolean = true,
    network: MutableStateFlow<Boolean> = MutableStateFlow(isOnline),
): AppServices {
    val status = mockk<SystemStatus>(relaxed = true) { every { online } returns network }
    val senses = FakeSenses()
    return mockk(relaxed = true) {
        every { clock } returns FakeClock()
        every { this@mockk.session } returns session
        every { prefs } returns FakePrefs()
        every { system } returns status
        every { sounds } returns senses
        every { haptics } returns senses
    }
}

/**
 * Draws one state of one screen in one [Form]. `./gradlew :feature:review:recordRoborazziDebug` writes the pictures to
 * `build/looks/<form>/<name>.png`; a state that cannot be drawn fails the test also without a picture.
 */
@OptIn(ExperimentalCoroutinesApi::class)
abstract class PictureTest(formName: String) {
    private val form = Form.valueOf(formName)

    /** Before the activity of [compose] starts: a change of the size afterwards costs two seconds. */
    @get:Rule(order = 0)
    val phone = object : ExternalResource() {
        override fun before() = RuntimeEnvironment.setQualifiers("+w${form.width}dp-h${form.height}dp-${form.dpi}dpi")
    }

    /** What the models read is there at once. */
    @get:Rule(order = 1)
    internal val main = MainRule(UnconfinedTestDispatcher())

    @get:Rule(order = 2)
    val compose = createAndroidComposeRule<ComponentActivity>()

    internal fun draw(name: String, services: AppServices, screen: @Composable () -> Unit) {
        // The clock stands: pictures do not wait for shimmers and spinners.
        compose.mainClock.autoAdvance = false
        compose.setContent {
            CompositionLocalProvider(
                LocalInspectionMode provides true,
                LocalNavigator provides NoNavigator,
                LocalRcOverlays provides NoOverlays,
                LocalAppServices provides services,
                LocalDensity provides Density(LocalDensity.current.density, form.fontScale),
            ) {
                RcTheme(dark = form.isDark) { Box(Modifier.fillMaxSize().background(RcTheme.colors.bg)) { screen() } }
            }
        }
        compose.mainClock.advanceTimeBy(1_000)
        val picture = generateSequence { picture() }.take(TRIES).firstOrNull { !it.isBlank() }
        assertNotNull(picture, "nothing is drawn").captureRoboImage("build/looks/${form.name.lowercase()}/$name.png")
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
    }
}

private object NoNavigator : Navigator {
    override fun push(route: AppRoute) = Unit
    override fun present(route: AppRoute) = Unit
    override fun replace(route: AppRoute) = Unit
    override fun pop() = Unit
    override fun switchTab(tab: AppTab) = Unit
    override fun showPaywall(reason: PaywallReason) = Unit
    override fun open(link: String): Boolean = true
    override fun openSystemURL(url: String) = Unit
}

private object NoOverlays : RcOverlays {
    override fun toast(toast: RcToast) = Unit
    override fun dialog(dialog: RcDialog) = Unit
    override fun sheet(title: String?, content: @Composable () -> Unit) = Unit
    override fun closeSheet() = Unit
    override fun clear() = Unit
}
