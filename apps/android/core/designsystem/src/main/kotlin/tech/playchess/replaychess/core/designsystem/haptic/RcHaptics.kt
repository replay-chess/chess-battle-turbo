package tech.playchess.replaychess.core.designsystem.haptic

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalView
import tech.playchess.replaychess.core.designsystem.generated.RcHaptic

/** Where the components send their haptics: a segment that changes, a slider that passes a step, a square that is picked. */
fun interface RcHaptics {
    fun perform(haptic: RcHaptic)

    companion object {
        val None = RcHaptics { }
    }
}

/** The app gives one that obeys the preference `sound.haptics`. Without it the components vibrate when the system allows it. */
val LocalRcHaptics = staticCompositionLocalOf<RcHaptics?> { null }

@Composable
fun rcHaptics(): RcHaptics {
    val view = LocalView.current
    return LocalRcHaptics.current ?: remember(view) { RcHaptics { it.perform(view) } }
}
