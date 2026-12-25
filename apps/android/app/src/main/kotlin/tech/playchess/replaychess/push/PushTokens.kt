package tech.playchess.replaychess.push

import android.content.Context
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import tech.playchess.replaychess.core.data.service.LaunchOptions
import tech.playchess.replaychess.core.data.service.PushTokenSink
import tech.playchess.replaychess.core.data.service.PushTokenSource
import java.util.Optional
import javax.inject.Inject
import kotlin.coroutines.resume

/**
 * Asks Firebase for the token of this phone. Firebase does not do it by itself (`firebase_messaging_auto_init_enabled`): there
 * is no token before the person allows push messages.
 */
class PushTokens @Inject constructor(
    @param:ApplicationContext private val context: Context,
    private val options: LaunchOptions,
) : PushTokenSource {
    // Without `app/google-services.json` there is no Firebase app, and every call to it would throw.
    override val isAvailable: Boolean get() = options.fixtures != null || FirebaseApp.getApps(context).isNotEmpty()

    override suspend fun token(): String? {
        // Everything of a scenario stays on the phone.
        if (options.fixtures != null) return "fixture"
        if (!isAvailable) return null
        return withTimeoutOrNull(WAIT_MILLIS) {
            suspendCancellableCoroutine { waiting ->
                // Our server sends to tokens, see PushService.
                @Suppress("DEPRECATION")
                FirebaseMessaging.getInstance().token.addOnCompleteListener { answer ->
                    // A failure, for example without Play services or a network, is tried again the next time.
                    if (waiting.isActive) waiting.resume(if (answer.isSuccessful) answer.result else null)
                }
            }
        }
    }

    private companion object {
        const val WAIT_MILLIS = 15_000L
    }
}

/** Keeps the token fresh: the permission can have been given in the settings of the phone, and Firebase changes tokens. */
class PushTokenCheck @Inject constructor(
    @param:ApplicationContext private val context: Context,
    private val source: PushTokens,
    private val sink: Optional<PushTokenSink>,
) {
    /** Call it whenever the app comes to the front. */
    suspend fun run() {
        if (!source.isAvailable || !NotificationManagerCompat.from(context).areNotificationsEnabled()) return
        val token = source.token() ?: return
        sink.ifPresent { it.onToken(token) }
    }
}
