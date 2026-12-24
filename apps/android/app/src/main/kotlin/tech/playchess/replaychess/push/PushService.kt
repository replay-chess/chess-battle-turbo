package tech.playchess.replaychess.push

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.runBlocking
import tech.playchess.replaychess.MainActivity
import tech.playchess.replaychess.R
import tech.playchess.replaychess.core.data.push.PushChannel
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.RouteParser
import tech.playchess.replaychess.core.data.service.PushGate
import tech.playchess.replaychess.core.data.service.PushTokenSink
import tech.playchess.replaychess.shell.OpenScreen
import java.util.Optional
import javax.inject.Inject

/**
 * Receives push messages. Without `app/google-services.json` Firebase never starts, no token exists and this service is
 * never called: the app runs as before.
 */
@AndroidEntryPoint
class PushService : FirebaseMessagingService() {
    @Inject lateinit var tokens: Optional<PushTokenSink>

    @Inject lateinit var gate: PushGate

    @Inject lateinit var openScreen: OpenScreen

    @Inject lateinit var links: RouteParser

    // Firebase would rather have installation ids. Our server sends to tokens (`token` of FCM HTTP v1), so tokens stay.
    @Suppress("OVERRIDE_DEPRECATION")
    override fun onNewToken(token: String) = tokens.ifPresent { it.onToken(token) }

    /** On a thread of Firebase, which gives it 20 seconds. */
    override fun onMessageReceived(message: RemoteMessage) {
        val push = PushMessage.parse(message.data) ?: return
        if (!isInTheWay(push, openScreen.route, links) && runBlocking { gate.mayShow() }) show(this, push)
    }

    internal companion object {
        /** No banner over a game, and none for the screen that is open already. */
        fun isInTheWay(push: PushMessage, open: AppRoute?, links: RouteParser): Boolean =
            open is AppRoute.Game || open != null && open == links.route(push.url)

        /** Does nothing when notifications are switched off for the app. */
        fun show(context: Context, message: PushMessage) {
            val manager = NotificationManagerCompat.from(context)
            if (!manager.areNotificationsEnabled()) return
            PushChannel.createAll(context)
            val tap = PushTap(message.id, message.signature, message.url).write(
                Intent(context, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            )
            val notification = NotificationCompat.Builder(context, message.channel.id)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(ContextCompat.getColor(context, tech.playchess.replaychess.core.designsystem.R.color.rc_accent))
                .setContentTitle(message.title)
                .setContentText(message.body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(message.body))
                .setContentIntent(
                    PendingIntent.getActivity(
                        context,
                        message.id.hashCode(),
                        tap,
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                    ),
                )
                .setAutoCancel(true)
                .build()
            try {
                manager.notify(message.tag, 0, notification)
            } catch (_: SecurityException) {
                // The permission was taken away between the check and here.
            }
        }
    }
}
