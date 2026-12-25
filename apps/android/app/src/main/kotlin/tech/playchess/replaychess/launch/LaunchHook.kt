package tech.playchess.replaychess.launch

import android.content.Intent
import tech.playchess.replaychess.core.data.route.AppRoute

/**
 * Reads the review options of a debug start (`docs/native/ARCHITECTURE.md` section 2.3). The class behind it is in
 * `src/debug`, so a release build has neither the options nor the code.
 */
interface LaunchHook {
    /** Runs before any service exists. Returns the web path to open, or null. */
    fun read(intent: Intent): String?

    /** A screen or sheet that has no web path. */
    fun screen(intent: Intent): AppRoute?
}
