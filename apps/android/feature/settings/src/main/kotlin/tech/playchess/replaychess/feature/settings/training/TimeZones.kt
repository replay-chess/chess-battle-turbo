package tech.playchess.replaychess.feature.settings.training

import java.time.DateTimeException
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlin.math.abs

/** Time zones as people know them: "London", not "Europe/London". */
internal object TimeZones {
    /**
     * @property city "New York"
     * @property region "America"
     * @property offset "UTC-05:00"
     */
    data class Zone(val id: String, val city: String, val region: String, val offset: String, val seconds: Int)

    private val groups = setOf("Africa", "America", "Antarctica", "Arctic", "Asia", "Atlantic", "Australia", "Europe", "Indian", "Pacific")

    fun city(id: String): String = id.substringAfterLast('/').replace('_', ' ')

    /** All zones with a city, from west to east. */
    fun all(at: Instant): List<Zone> = ZoneId.getAvailableZoneIds()
        .filter { it.substringBefore('/', "") in groups }
        .mapNotNull { zone(it, at) }
        .sortedWith(compareBy(Zone::seconds, Zone::city))

    fun zone(id: String, at: Instant): Zone? {
        val seconds = ruleOf(id)?.rules?.getOffset(at)?.totalSeconds ?: return null
        val minutes = abs(seconds) / 60
        val offset = "UTC%s%02d:%02d".format(Locale.ROOT, if (seconds < 0) "-" else "+", minutes / 60, minutes % 60)
        return Zone(id, city(id), id.substringBefore('/'), offset, seconds)
    }

    fun search(text: String, zones: List<Zone>): List<Zone> {
        val words = text.trim()
        if (words.isEmpty()) return zones
        return zones.filter { zone -> listOf(zone.city, zone.region, zone.offset, zone.id).any { it.contains(words, ignoreCase = true) } }
    }

    /** Two names of the same clock ("Asia/Calcutta" and "Asia/Kolkata"), in winter and in summer. */
    fun isSameClock(one: String, other: String, at: Instant): Boolean {
        if (one == other) return true
        val a = ruleOf(one)?.rules ?: return false
        val b = ruleOf(other)?.rules ?: return false
        return listOf(0L, 91L, 182L, 273L).map { at.plusSeconds(it * DAY) }.all { a.getOffset(it) == b.getOffset(it) }
    }

    private fun ruleOf(id: String): ZoneId? = try {
        ZoneId.of(id)
    } catch (_: DateTimeException) {
        null
    }

    private const val DAY = 86_400L
}
