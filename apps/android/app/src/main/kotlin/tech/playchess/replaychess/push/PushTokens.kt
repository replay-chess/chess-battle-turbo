package tech.playchess.replaychess.push

import android.content.Context
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import dagger.hilt.android.qualifiers.ApplicationContext
import tech.playchess.replaychess.core.data.service.PushTokenSink
import java.util.Optional
import javax.inject.Inject

/**
 * Asks Firebase for the token of this phone. Firebase does not do it by itself (`firebase_messaging_auto_init_enabled`): there
 * is no token before the person allows push messages.
 */
class PushTokens @Inject constructor(
    @param:ApplicationContext private val context: Context,
    private val sink: Optional<PushTokenSink>,
) {
    /** Call it whenever the app comes to the front: that is also when the permission has just been given. */
    fun ask() {
        // Without `app/google-services.json` there is no Firebase app, and the line after this would throw.
        if (FirebaseApp.getApps(context).isEmpty()) return
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return
        // A failure, for example without Play services or a network, is tried again the next time.
        // Our server sends to tokens, see PushService.
        @Suppress("DEPRECATION")
        FirebaseMessaging.getInstance().token.addOnSuccessListener { token -> sink.ifPresent { it.onToken(token) } }
    }
}
