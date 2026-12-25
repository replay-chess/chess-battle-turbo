package tech.playchess.replaychess.feature.coach

import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.CoachContext
import tech.playchess.replaychess.core.data.model.CoachLine
import tech.playchess.replaychess.core.data.model.CoachQuota
import tech.playchess.replaychess.core.data.model.QuotaScope
import tech.playchess.replaychess.core.data.model.QuotaState
import tech.playchess.replaychess.core.data.model.isoMillis
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The words of the coach (`apps/web/lib/coach/copy.ts`). */
internal object CoachText {
    const val ILLEGAL = "That move isn’t legal here."
    const val IN_FLIGHT = "Still answering your last question on another device."
    const val GONE = "This conversation is no longer available. Go back and open it again."
    const val CHECKED = "Every answer is checked against the engine before you see it."
    const val COULD_NOT_ANSWER = "The coach couldn’t answer."
    const val CONNECTION_LOST = "Connection lost. The part above was checked."

    fun burst(seconds: Int): String = if (seconds > 0) "Too many questions at once. Try again in $seconds s." else "You can ask again."

    /** Why no more questions go out, and until when. */
    fun limit(quota: CoachQuota, zone: ZoneId = ZoneId.systemDefault()): String {
        val day = date(quota, zone)
        return when {
            quota.isTrial && quota.scope == QuotaScope.Day ->
                "You’ve used today’s trial questions. They reset at midnight in your time zone."
            quota.isTrial ->
                "You’ve used the coach questions included in your trial. Full fair use starts with your membership on $day."
            quota.scope == QuotaScope.Day ->
                "You’ve reached today’s fair-use limit for coach questions. It resets at midnight in your time zone."
            else -> "You’ve reached this month’s fair-use limit for coach questions. It resets on $day."
        }
    }

    /** "Fair-use pause · resets 00:00 · in 5h 12m" */
    fun pause(quota: CoachQuota, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
        if (quota.isTrial && quota.scope != null && quota.scope != QuotaScope.Day) return "Fair-use pause · membership starts ${date(quota, zone)}"
        val left = ((quota.resetsAt.isoMillis() ?: now) - now).coerceAtLeast(0)
        if (left >= DAY_MILLIS) return "Fair-use pause · resets ${date(quota, zone)}"
        val minutes = left / 60_000
        val time = at(quota, zone, "HH:mm")
        return "Fair-use pause · resets $time · in " + if (minutes >= 60) "${minutes / 60}h ${minutes % 60}m" else "${minutes}m"
    }

    /** "1 Dec" */
    private fun date(quota: CoachQuota, zone: ZoneId): String = at(quota, zone, "d MMM")

    private fun at(quota: CoachQuota, zone: ZoneId, pattern: String): String {
        val moment = quota.resetsAt.isoMillis()?.let(Instant::ofEpochMilli) ?: return ""
        return DateTimeFormatter.ofPattern(pattern, Locale.ENGLISH).format(moment.atZone(zone))
    }

    private val CoachQuota.isTrial: Boolean get() = period == "trial"

    /** One line, no control characters, single spaces. */
    fun clean(question: CharSequence): String =
        question.map { if (it.isISOControl()) ' ' else it }.joinToString("").split(SPACES).filter(String::isNotEmpty).joinToString(" ")

    /** The first sentence of a fallback has the engine's line, the rest says why. */
    fun fallback(text: String): Pair<String, String?> {
        val end = text.indexOf(").")
        if (end < 0) return text to null
        return text.take(end + 2) to text.drop(end + 2).trim().ifEmpty { null }
    }

    /** "19.Rxf5 Bh2+ 20.Kh1 (+2.7)" */
    fun line(line: CoachLine): String {
        var number = line.moveNo
        var side = line.sideToMove
        val moves = line.san.mapIndexed { index, san ->
            val text = if (side == Side.WHITE) "$number.$san" else if (index == 0) "$number…$san" else san
            if (side == Side.BLACK) number++
            side = if (side == Side.WHITE) Side.BLACK else Side.WHITE
            text
        }
        return moves.joinToString(" ") + if (line.evalText.isEmpty()) "" else " (${line.evalText})"
    }

    /** "After 18…Bg3 · vs tal_fan_77" */
    fun about(context: CoachContext?): String {
        val game = context?.game ?: return "About your recent games"
        val place = context.plyView?.position?.label?.substringBefore(" · ")?.ifEmpty { null } ?: return "Your game vs ${game.opponentName}"
        return "$place · vs ${game.opponentName}"
    }

    /** "Position after 18…Bg3, White to move. Play a move to ask what if." [place]: "After 18…Bg3 · White to move". */
    fun board(place: String, canPlay: Boolean): String {
        if (place.isEmpty()) return "Coach’s board"
        val spoken = "Position " + place.split(" · ").joinToString(", ").replaceFirstChar { it.lowercase(Locale.ROOT) }
        return if (canPlay) "$spoken. Play a move to ask what if." else "$spoken."
    }

    private val SPACES = Regex("\\s+")
    private const val DAY_MILLIS = 24 * 3_600_000L
}

/** No more questions go out for now. */
internal val CoachQuota.isUsedUp: Boolean get() = state == QuotaState.Reached || state == QuotaState.Ended
