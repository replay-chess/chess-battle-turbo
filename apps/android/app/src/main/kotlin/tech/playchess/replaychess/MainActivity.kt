package tech.playchess.replaychess

import android.app.UiModeManager
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.KeyboardShortcutInfo
import android.view.Menu
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.AndroidEntryPoint
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.data.model.ThemeChoice
import tech.playchess.replaychess.core.data.service.LichessReturns
import tech.playchess.replaychess.core.data.service.PushClickReporter
import tech.playchess.replaychess.core.designsystem.generated.RcMotionSetting
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feedback.AppHaptics
import tech.playchess.replaychess.launch.LaunchHook
import tech.playchess.replaychess.push.PushTap
import tech.playchess.replaychess.push.PushTokenCheck
import tech.playchess.replaychess.shell.AppShell
import tech.playchess.replaychess.shell.ShellViewModel
import tech.playchess.replaychess.shell.Shortcuts
import tech.playchess.replaychess.shell.onShortcut
import java.util.Optional
import javax.inject.Inject

/** The one activity of the app: the window, the theme, and everything that comes in through an intent. */
@AndroidEntryPoint
class MainActivity : ComponentActivity() {
    @Inject lateinit var haptics: AppHaptics

    @Inject lateinit var pushClicks: Optional<PushClickReporter>

    @Inject lateinit var lichess: LichessReturns

    @Inject lateinit var pushTokens: PushTokenCheck

    private val shell: ShellViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        val splash = installSplashScreen()
        // Before super.onCreate: that call makes the first services, and the hook decides which ones.
        val debugRoute = launchHook()?.read(intent)
        super.onCreate(savedInstanceState)
        // A phone that is busy, or a file that takes long: after a moment the app goes on with the same picture itself.
        val holdsUntil = SystemClock.uptimeMillis() + SPLASH_MOST_MILLIS
        splash.setKeepOnScreenCondition { shell.state.value.isLoading && SystemClock.uptimeMillis() < holdsUntil }
        enableEdgeToEdge()
        haptics.attach(findViewById<View>(android.R.id.content))
        // After a rotation or the end of the process the stacks are back already, and the intent is an old one.
        if (savedInstanceState == null) {
            debugRoute?.let(shell.navigator::openFromOutside) ?: handle(intent)
            launchHook()?.screen(intent)?.let(shell.navigator::present)
        }
        setContent {
            val state by shell.state.collectAsStateWithLifecycle()
            val dark = when (state.appearance.theme) {
                ThemeChoice.Light -> false
                ThemeChoice.Dark -> true
                ThemeChoice.System -> isSystemInDarkTheme()
            }
            DisposableEffect(dark) {
                val bars = SystemBarStyle.auto(Color.Transparent.toArgb(), Color.Transparent.toArgb()) { dark }
                enableEdgeToEdge(statusBarStyle = bars, navigationBarStyle = bars)
                // The system would lay its own white or black behind its three buttons. The shell has the right colour.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
                onDispose {}
            }
            DisposableEffect(state.appearance.theme) {
                tellSystem(state.appearance.theme)
                onDispose {}
            }
            RcTheme(dark = dark, motion = RcMotionSetting.entries.first { it.key == state.appearance.motion.key }) {
                AppShell(shell, state, haptics)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        shell.onVisible(true)
        lifecycleScope.launch { pushTokens.run() }
    }

    override fun onPause() {
        super.onPause()
        shell.onVisible(false)
    }

    /** For a keyboard: Ctrl and 1 to 5 for the tabs, Ctrl and a comma for the settings, as in the app for iPad. */
    override fun onKeyShortcut(keyCode: Int, event: KeyEvent): Boolean {
        val isUsed = event.hasModifiers(KeyEvent.META_CTRL_ON) && shell.onShortcut(keyCode)
        return isUsed || super.onKeyShortcut(keyCode, event)
    }

    override fun onProvideKeyboardShortcuts(data: MutableList<KeyboardShortcutGroup>, menu: Menu?, deviceId: Int) {
        super.onProvideKeyboardShortcuts(data, menu, deviceId)
        val keys = Shortcuts.entries.map { KeyboardShortcutInfo(it.label, it.keyCode, KeyEvent.META_CTRL_ON) }
        data += KeyboardShortcutGroup(getString(R.string.app_name), keys)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val debugRoute = launchHook()?.read(intent)
        if (debugRoute != null) shell.navigator.openFromOutside(debugRoute) else handle(intent)
    }

    private fun handle(intent: Intent) {
        val tap = PushTap.read(intent)
        when {
            tap != null -> {
                pushClicks.ifPresent { it.onClicked(tap.id, tap.signature) }
                shell.navigator.openFromPush(tap.url)
            }
            intent.action == Intent.ACTION_VIEW ->
                intent.dataString?.let { link -> if (!lichess.offer(link)) shell.navigator.openFromOutside(link) }
        }
    }

    /** The next splash screen gets the colours of the app, not of the phone. */
    private fun tellSystem(theme: ThemeChoice) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        getSystemService(UiModeManager::class.java)?.setApplicationNightMode(
            when (theme) {
                ThemeChoice.Light -> UiModeManager.MODE_NIGHT_NO
                ThemeChoice.Dark -> UiModeManager.MODE_NIGHT_YES
                ThemeChoice.System -> UiModeManager.MODE_NIGHT_AUTO
            },
        )
    }

    private fun launchHook(): LaunchHook? =
        EntryPointAccessors.fromApplication(this, LaunchEntryPoint::class.java).launchHook().orElse(null)

    private companion object {
        const val SPLASH_MOST_MILLIS = 2_000L
    }

    @EntryPoint
    @InstallIn(SingletonComponent::class)
    interface LaunchEntryPoint {
        fun launchHook(): Optional<LaunchHook>
    }
}
