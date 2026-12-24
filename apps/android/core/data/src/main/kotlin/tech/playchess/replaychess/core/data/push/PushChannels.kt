package tech.playchess.replaychess.core.data.push

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.provider.Settings

/** The notification channels, one per switch of the notification settings (`10` section 9.5). */
enum class PushChannel(val id: String, val title: String, val importance: Int) {
    Challenge("challenge", "Challenges from friends", NotificationManager.IMPORTANCE_HIGH),
    TournamentStart("tournament_start", "Tournament starting", NotificationManager.IMPORTANCE_HIGH),
    ReviewReady("review_ready", "Your review is ready", NotificationManager.IMPORTANCE_DEFAULT),
    MistakesDue("mistakes_due", "Mistakes due today", NotificationManager.IMPORTANCE_DEFAULT),
    WeeklyProgress("weekly_progress", "Weekly progress", NotificationManager.IMPORTANCE_LOW),
    Account("account", "Membership and account", NotificationManager.IMPORTANCE_DEFAULT),
    ;

    companion object {
        /** The channel of a `kind` from the server. One we do not know yet goes to [Account]. */
        fun ofKind(kind: String): PushChannel = when (kind) {
            "CHALLENGE" -> Challenge
            "TOURNAMENT_STARTING", "TOURNAMENT_NEW" -> TournamentStart
            "REVIEW_READY" -> ReviewReady
            "MISTAKES_DUE" -> MistakesDue
            "WEEKLY_PROGRESS" -> WeeklyProgress
            else -> Account
        }

        /** Creates every channel. Calling it again changes nothing. */
        fun createAll(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.createNotificationChannels(entries.map { NotificationChannel(it.id, it.title, it.importance) })
        }

        /** The system's page of this app's notifications, for the settings screen. */
        fun systemSettings(context: Context): Intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
    }
}
