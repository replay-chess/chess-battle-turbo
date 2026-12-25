package tech.playchess.replaychess.shell.panel

import tech.playchess.replaychess.core.data.model.DevicePreferences
import tech.playchess.replaychess.core.data.route.NotificationEntry
import tech.playchess.replaychess.core.data.service.PushAllowance
import tech.playchess.replaychess.shell.dayText
import tech.playchess.replaychess.shell.instant
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * When the app may bring up its question about notifications (`11` section 7.3). These are facts about the phone and not about
 * a person, so they stay after a sign-out.
 */
internal object NotificationRules {
    private const val PAUSE_MILLIS = 30L * 24 * 60 * 60 * 1_000
    private val CLOCK = DateTimeFormatter.ofPattern("HH:mm", Locale.ENGLISH)

    fun allows(entry: NotificationEntry, allowance: PushAllowance, device: DevicePreferences, now: Long): Boolean = when (entry) {
        NotificationEntry.Settings -> true
        NotificationEntry.Challenge -> allowance == PushAllowance.Unasked
        NotificationEntry.ReviewComplete, NotificationEntry.BankAdd ->
            allowance == PushAllowance.Unasked && !device.notificationPromptShown && now >= (device.notificationPromptSnoozedUntil ?: 0)
    }

    /** After a review and after the first mistakes the app asks by itself, and that only once. */
    fun comesOnce(entry: NotificationEntry): Boolean = entry == NotificationEntry.ReviewComplete || entry == NotificationEntry.BankAdd

    fun afterNotNow(device: DevicePreferences, now: Long): DevicePreferences = device.copy(notificationPromptSnoozedUntil = now + PAUSE_MILLIS)

    /** "Reminders are on. Next one today at 19:00." */
    fun confirmation(nextReminderAt: String?, now: Instant, zone: ZoneId): String {
        val next = nextReminderAt?.let(::instant)?.atZone(zone) ?: return "Push is on for this device."
        return "Reminders are on. Next one ${dayText(next.toLocalDate(), now.atZone(zone).toLocalDate())} at ${CLOCK.format(next)}."
    }
}
