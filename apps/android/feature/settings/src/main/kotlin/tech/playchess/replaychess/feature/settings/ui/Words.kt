package tech.playchess.replaychess.feature.settings.ui

import java.text.NumberFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale

/** Numbers and days as the settings write them. The app speaks English on every phone. */
internal object Words {
    private val numbers = NumberFormat.getIntegerInstance(Locale.US)
    private val short = DateTimeFormatter.ofPattern("d MMM", Locale.US)
    private val year = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.US)
    private val long = DateTimeFormatter.ofPattern("d MMMM yyyy", Locale.US)

    /** 1234 → "1,234" */
    fun number(value: Int): String = numbers.format(value.coerceAtLeast(0))

    /** 1 → "1 game", 1234 → "1,234 games" */
    fun count(value: Int, one: String, many: String = one + "s"): String = if (value == 1) "1 $one" else "${number(value)} $many"

    fun instant(iso: String?): Instant? = try {
        iso?.takeIf(String::isNotEmpty)?.let(Instant::parse)
    } catch (_: DateTimeParseException) {
        null
    }

    /** "24 Dec", or "soon" without a day. */
    fun day(iso: String?, zone: ZoneId = ZoneId.systemDefault()): String = instant(iso)?.atZone(zone)?.format(short) ?: "soon"

    /** "24 Dec 2026", empty without a day. */
    fun dayOfYear(iso: String?, zone: ZoneId = ZoneId.systemDefault()): String = instant(iso)?.atZone(zone)?.format(year).orEmpty()

    /** "2026-12-01" → "1 December 2026" */
    fun date(day: String): String = try {
        LocalDate.parse(day.take(10)).format(long)
    } catch (_: DateTimeParseException) {
        day
    }

    /** 8 → "08:00" */
    fun hour(hour: Int): String = "%02d:00".format(Locale.ROOT, hour)

    /** 90 → "1:30" */
    fun clock(seconds: Long): String = seconds.coerceAtLeast(0).let { "%d:%02d".format(Locale.ROOT, it / 60, it % 60) }

    /** "r••••@gmail.com" */
    fun masked(email: String): String {
        val at = email.lastIndexOf('@')
        return if (at > 0) "${email.first()}••••${email.substring(at)}" else "••••"
    }
}
