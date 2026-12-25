package tech.playchess.replaychess.feedback

import android.content.Context
import com.posthog.PersonProfiles
import com.posthog.PostHog
import com.posthog.PostHogConfig
import com.posthog.android.PostHogAndroid
import com.posthog.android.PostHogAndroidConfig
import dagger.hilt.android.qualifiers.ApplicationContext
import tech.playchess.replaychess.BuildConfig
import tech.playchess.replaychess.core.data.service.AnalyticsSink
import javax.inject.Inject
import javax.inject.Singleton

/**
 * PostHog. `:core:data` calls it only while the person allows analytics, so the library is not even started before that.
 * Without a key (`-Prc.posthogKey`) nothing is collected.
 */
@Singleton
class PostHogSink @Inject constructor(@ApplicationContext private val context: Context) : AnalyticsSink {
    private var isRunning = false
    private var isSetUp = false

    override fun track(name: String, properties: Map<String, Any?>) {
        if (!start()) return
        PostHog.capture(name, properties = buildMap { for ((key, value) in properties) if (value != null) put(key, value) })
    }

    override fun screen(path: String) {
        if (start()) PostHog.screen(path)
    }

    override fun identify(userRef: String) {
        if (start()) PostHog.identify(userRef)
    }

    @Synchronized
    override fun reset() {
        if (!isRunning) return
        // The id is forgotten first, then nothing more is sent.
        PostHog.reset()
        PostHog.optOut()
        isRunning = false
    }

    @Synchronized
    private fun start(): Boolean {
        if (BuildConfig.POSTHOG_KEY.isEmpty() || isRunning) return isRunning
        if (!isSetUp) {
            // Screens and events are sent by the app itself; the library collects nothing behind its back.
            val config = PostHogAndroidConfig(
                BuildConfig.POSTHOG_KEY,
                BuildConfig.POSTHOG_HOST.ifEmpty { PostHogConfig.DEFAULT_HOST },
                captureApplicationLifecycleEvents = false,
                captureDeepLinks = false,
                captureScreenViews = false,
            ).apply {
                sessionReplay = false
                preloadFeatureFlags = false
                sendFeatureFlagEvent = false
                personProfiles = PersonProfiles.IDENTIFIED_ONLY
            }
            PostHogAndroid.setup(context, config)
            isSetUp = true
        }
        PostHog.optIn()
        PostHog.register("app_env", BuildConfig.APP_ENV)
        PostHog.register("platform", "android")
        isRunning = true
        return true
    }
}
