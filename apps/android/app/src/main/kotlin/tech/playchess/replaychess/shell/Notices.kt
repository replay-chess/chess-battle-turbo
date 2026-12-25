package tech.playchess.replaychess.shell

import tech.playchess.replaychess.core.data.model.NoticeArea
import tech.playchess.replaychess.core.data.model.NoticeMode
import tech.playchess.replaychess.core.data.model.SystemNotice
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import java.time.DateTimeException
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale

/** One line under the top bar (`11` section 12). [key]: closing it closes only this kind of this notice. */
internal data class NoticeBanner(val key: String, val tone: RcBannerTone, val text: String, val canClose: Boolean)

/** The banner for a notice, or null when there is nothing to say now. */
internal fun SystemNotice.banner(now: Instant, zone: ZoneId): NoticeBanner? {
    val start = instant(startsAt) ?: return null
    val end = instant(endsAt) ?: return null
    return when (mode) {
        NoticeMode.Scheduled -> if (now < start && Duration.between(now, start) <= Duration.ofHours(24)) {
            val day = when (val date = start.atZone(zone).toLocalDate()) {
                now.atZone(zone).toLocalDate() -> "today"
                now.atZone(zone).toLocalDate().plusDays(1) -> "tomorrow"
                else -> "on ${DAY.format(date)}"
            }
            val text = "Scheduled maintenance $day at ${clockText(start, zone)}. Games in progress will resume."
            NoticeBanner("$id:scheduled", RcBannerTone.Info, text, canClose = true)
        } else {
            null
        }
        NoticeMode.Active -> {
            val paused = affects.mapNotNull(AREAS::get).distinct()
            val back = if (now < end) "Back around ${clockText(end, zone)}." else "We’ll be back shortly."
            val text = when {
                NoticeArea.All in affects -> "ReplayChess is getting an upgrade. $back"
                paused.isEmpty() -> return null
                else -> "${sentence(paused)} paused for maintenance. $back"
            }
            NoticeBanner("$id:active", RcBannerTone.Warn, text, canClose = false)
        }
        NoticeMode.Resolved -> if (now < end.plus(RESOLVED_STAYS)) {
            NoticeBanner("$id:resolved", RcBannerTone.Good, "Maintenance is over. Everything is back.", canClose = true)
        } else {
            null
        }
        NoticeMode.Unknown -> null
    }
}

/** `14:00 UTC (19:30 your time)`, or only the first part where both are the same. */
internal fun clockText(time: Instant, zone: ZoneId): String {
    val utc = CLOCK.format(time.atZone(ZoneOffset.UTC))
    val own = CLOCK.format(time.atZone(zone))
    return if (utc == own) "$utc UTC" else "$utc UTC ($own your time)"
}

/** `mm:ss`, from an hour on `h:mm:ss`. */
internal fun countdownText(left: Duration): String {
    val seconds = left.seconds.coerceAtLeast(0)
    val (hours, minutes, rest) = Triple(seconds / 3600, seconds / 60 % 60, seconds % 60)
    return if (hours > 0) "%d:%02d:%02d".format(Locale.ROOT, hours, minutes, rest) else "%02d:%02d".format(Locale.ROOT, minutes, rest)
}

internal fun instant(text: String): Instant? = try {
    Instant.parse(text)
} catch (_: DateTimeException) {
    null
}

private fun sentence(areas: List<String>): String {
    val list = if (areas.size == 1) areas.single() else areas.dropLast(1).joinToString(", ") + " and " + areas.last()
    val isPlural = areas.size > 1 || areas.single().endsWith("s")
    return list.replaceFirstChar(Char::uppercase) + if (isPlural) " are" else " is"
}

private val AREAS = mapOf(NoticeArea.Online to "online play", NoticeArea.Coach to "the coach", NoticeArea.Import to "game imports")
private val RESOLVED_STAYS = Duration.ofMinutes(10)
private val CLOCK: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm", Locale.ENGLISH)
private val DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE d MMM", Locale.ENGLISH)
