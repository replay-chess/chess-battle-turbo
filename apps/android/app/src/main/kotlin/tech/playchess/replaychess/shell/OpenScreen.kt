package tech.playchess.replaychess.shell

import tech.playchess.replaychess.core.data.route.AppRoute
import javax.inject.Inject
import javax.inject.Singleton

/** The screen that the person looks at. The activity tells it, and a push message asks before it shows a notification. */
@Singleton
class OpenScreen @Inject constructor() {
    @Volatile
    private var read: () -> AppRoute? = { null }

    /** Null: the app is not on the screen. */
    val route: AppRoute? get() = read()

    fun show(route: () -> AppRoute?) {
        read = route
    }

    fun hide() {
        read = { null }
    }
}
