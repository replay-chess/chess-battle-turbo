package tech.playchess.replaychess.feature.membership

import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.GraphicsMode
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/**
 * Draws every state of every screen on a small phone, a phone and a tablet, light and dark, and with the largest text. A
 * state that cannot be drawn fails. `./gradlew :feature:membership:recordRoborazziDebug` writes the pictures to `build/looks`.
 */
@RunWith(ParameterizedRobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LooksTest(private val form: String, private val name: String) {
    private enum class Form(val qualifiers: String, val isDark: Boolean = false, val fontScale: Float = 1f) {
        Phone("w411dp-h820dp-420dpi"),
        Dark("w411dp-h820dp-420dpi", isDark = true),
        Small("w360dp-h680dp-320dpi"),
        Tablet("w900dp-h1200dp-240dpi"),
        Large("w411dp-h1600dp-420dpi", fontScale = 2f),
    }

    private val now = Form.valueOf(form)

    /** Before the activity of [compose] starts. */
    @get:Rule(order = 0)
    val screen = object : ExternalResource() {
        override fun before() = RuntimeEnvironment.setQualifiers("+${now.qualifiers}")
    }

    @get:Rule(order = 1)
    val compose = createComposeRule()

    @Test
    fun looks() {
        val screen = SCREENS.getValue(name)
        val frame = mutableIntStateOf(0)
        compose.setContent {
            CompositionLocalProvider(
                LocalInspectionMode provides true,
                LocalNavigator provides FakeNavigator(),
                LocalRcOverlays provides NoOverlays,
                LocalDensity provides Density(LocalDensity.current.density, now.fontScale),
            ) {
                RcTheme(dark = now.isDark) { Box(Modifier.fillMaxSize().drawBehind { frame.intValue }.background(RcTheme.colors.bg)) { screen() } }
            }
        }
        // Not `onRoot().captureRoboImage`: that one takes a blank picture when the window has not drawn its first frame yet. This
        // one can be blank too, when a screen draws only once: then it draws another frame.
        var picture: Bitmap
        var tries = 0
        do {
            compose.runOnIdle { frame.intValue++ }
            compose.waitForIdle()
            picture = compose.onRoot().captureToImage().asAndroidBitmap()
        } while (picture.isBlank() && ++tries < 20)
        assertFalse("Nothing was drawn", picture.isBlank())
        picture.captureRoboImage("build/looks/${form.lowercase()}/$name.png")
    }

    private fun Bitmap.isBlank(): Boolean {
        val pixels = IntArray(width * height).also { getPixels(it, 0, width, 0, 0, width, height) }
        return pixels.all { it == pixels[0] }
    }

    companion object {
        private val SCREENS: Map<String, @Composable () -> Unit> = membershipLooks

        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0} {1}")
        fun pictures() = Form.entries.flatMap { form -> SCREENS.keys.map { arrayOf(form.name, it) } }
    }
}
