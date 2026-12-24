package tech.playchess.replaychess.core.designsystem.theme

import android.app.UiModeManager
import android.content.Context
import android.database.ContentObserver
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.platform.LocalContext

/** Settings > Accessibility > Remove Animations, followed while the app is open. */
@Composable
internal fun systemReducesMotion(): Boolean {
    val context = LocalContext.current
    val reduces by produceState(context.animationsAreOff(), context) {
        val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) {
                value = context.animationsAreOff()
            }
        }
        context.contentResolver.registerContentObserver(
            Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE),
            false,
            observer,
        )
        awaitDispose { context.contentResolver.unregisterContentObserver(observer) }
    }
    return reduces
}

private fun Context.animationsAreOff(): Boolean =
    Settings.Global.getFloat(contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f

/** Settings > Accessibility > Contrast, medium or high. Android 14 and up. */
@Composable
internal fun systemHighContrast(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return false
    val context = LocalContext.current
    val high by produceState(false, context) {
        val manager = context.getSystemService(UiModeManager::class.java) ?: return@produceState
        value = manager.contrast >= HIGH_CONTRAST
        val listener = UiModeManager.ContrastChangeListener { contrast -> value = contrast >= HIGH_CONTRAST }
        manager.addContrastChangeListener(context.mainExecutor, listener)
        awaitDispose { manager.removeContrastChangeListener(listener) }
    }
    return high
}

private const val HIGH_CONTRAST = 0.5f
