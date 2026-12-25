package tech.playchess.replaychess.feature.membership

import tech.playchess.replaychess.core.data.model.MeData
import tech.playchess.replaychess.core.data.model.isoMillis
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The days of a membership in the time zone of the account. */
internal class Days(val now: Instant, val zone: ZoneId) {
    fun at(text: String?): Instant? = text.isoMillis()?.let(Instant::ofEpochMilli)

    fun isOver(text: String?): Boolean = at(text)?.let { it <= now } ?: false

    /** "12 Nov" */
    fun short(at: Instant?): String = at?.let { SHORT.format(it.atZone(zone)) } ?: UNKNOWN

    fun short(text: String?): String = short(at(text))

    /** "12 Nov 2026" */
    fun long(text: String?): String = at(text)?.let { LONG.format(it.atZone(zone)) } ?: UNKNOWN

    /** "November" */
    fun month(text: String?): String = MONTH.format((at(text) ?: now).atZone(zone))

    fun monthLater(text: String?): Instant = (at(text) ?: now).atZone(zone).plusMonths(1).toInstant()

    companion object {
        private const val UNKNOWN = "the last day"
        private val SHORT = DateTimeFormatter.ofPattern("d MMM", Locale.UK)
        private val LONG = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.UK)
        private val MONTH = DateTimeFormatter.ofPattern("LLLL", Locale.UK)

        fun zoneOf(me: MeData?): ZoneId = me?.user?.timeZone?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: ZoneId.systemDefault()
    }
}
