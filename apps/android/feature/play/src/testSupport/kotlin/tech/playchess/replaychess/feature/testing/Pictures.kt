package tech.playchess.replaychess.feature.testing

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
import org.junit.Rule
import org.junit.rules.ExternalResource
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.service.AppServices
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import java.time.Duration
import kotlin.test.assertNotNull

/** [bars]: what the shell's bar and its tab bar take from [height]. */
enum class Form(val width: Int, val height: Int, val dpi: Int, val bars: Int, val isDark: Boolean = false, val fontScale: Float = 1f) {
    Phone(411, 860, 420, bars = 110),
    Dark(411, 860, 420, bars = 110, isDark = true),
    Small(360, 600, 320, bars = 110),
    Tablet(800, 1240, 240, bars = 60),
    Large(411, 860, 420, bars = 110, fontScale = 2f),
}

private val services = mockk<AppServices>(relaxed = true) { every { clock } returns FakeClock() }

/**
 * Draws one state of one screen in one [form]. `./gradlew :feature:play:recordRoborazziDebug` writes the pictures to
 * `build/looks/<form>/<name>.png`; a state that cannot be drawn fails the test also without a picture.
 */
abstract class PictureTest(formName: String, hasBars: Boolean) {
    private val form = Form.valueOf(formName)

    /** Before the activity of [compose] starts: a change of the size afterwards costs two seconds. */
    @get:Rule(order = 0)
    val phone = object : ExternalResource() {
        override fun before() {
            val height = if (hasBars) form.height - form.bars else form.height
            RuntimeEnvironment.setQualifiers("+w${form.width}dp-h${height}dp-${form.dpi}dpi")
        }
    }

    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<ComponentActivity>()

    protected fun draw(name: String, screen: @Composable () -> Unit) {
        // Reduce motion is on here, or the pictures would wait for shimmers and spinners.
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

        /** For the parameters of a test: every name in every form. Text, because Robolectric loads the classes twice. */
        fun forms(names: Collection<String>): List<Array<Any>> = Form.entries.flatMap { form -> names.map { arrayOf(form.name, it) } }
    }
}
