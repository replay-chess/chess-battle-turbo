package tech.playchess.replaychess.shell

import android.view.KeyEvent
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.navigation.Gate

/** What a keyboard can do in the whole app, each with Ctrl. */
internal enum class Shortcuts(val keyCode: Int, val label: String, val tab: AppTab? = null) {
    Home(KeyEvent.KEYCODE_1, "Home", AppTab.Home),
    Play(KeyEvent.KEYCODE_2, "Play", AppTab.Play),
    Train(KeyEvent.KEYCODE_3, "Train", AppTab.Train),
    Learn(KeyEvent.KEYCODE_4, "Learn", AppTab.Learn),
    Review(KeyEvent.KEYCODE_5, "Review", AppTab.Review),
    Settings(KeyEvent.KEYCODE_COMMA, "Settings"),
}

/** False: not a key of ours, or not now. A game and a question of a sheet are not left by accident. */
internal fun ShellViewModel.onShortcut(keyCode: Int): Boolean {
    val key = Shortcuts.entries.firstOrNull { it.keyCode == keyCode } ?: return false
    if (navigator.gate != Gate.Open || navigator.sheet != null || navigator.showsGame) return false
    if (key.tab != null) selectTab(key.tab) else navigator.push(AppRoute.Settings)
    return true
}
