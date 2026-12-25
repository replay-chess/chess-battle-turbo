package tech.playchess.replaychess.feature.train

import androidx.compose.runtime.Immutable
import tech.playchess.replaychess.core.data.model.OpeningNote
import tech.playchess.replaychess.core.data.model.PhaseScore
import tech.playchess.replaychess.core.data.model.Weakness
import tech.playchess.replaychess.core.data.model.WeaknessGames
import tech.playchess.replaychess.core.data.model.WeaknessListMode
import tech.playchess.replaychess.core.data.model.WeaknessRow
import tech.playchess.replaychess.core.data.model.WeaknessStepState
import tech.playchess.replaychess.core.data.model.WeaknessUpdating
import java.util.Locale
import kotlin.math.roundToInt

/** The words of the Weakness Profile (`apps/web/components/train/weakness/copy.ts`). */
internal object WeaknessText {
    /** Games before there is a profile. */
    const val SHOWN = 20

    fun insufficientTitle(games: WeaknessGames): String {
        if (games.analysed == 0 && games.inScope == 0) return "Play or import 20 games and we can tell you what keeps costing you points"
        val left = maxOf(1, SHOWN - games.analysed)
        return "$left more ${TrainText.plural(left, "game")} and we can tell you what keeps costing you points"
    }

    fun bulletOffer(profile: Weakness): String? = profile.offers.includeBullet?.let {
        "You have ${it.bulletGames} bullet ${TrainText.plural(it.bulletGames, "game")} from the last ${profile.scope.months} months. Include them?"
    }

    // Building

    fun computingTitle(profile: Weakness): String {
        val target = profile.progress?.target ?: SHOWN
        return if (profile.games.inScope > target) {
            "Analysing your $target newest games"
        } else {
            "Analysing $target ${TrainText.plural(target, "game")}"
        }
    }

    fun computingNote(profile: Weakness): String? =
        if ((profile.progress?.target ?: 0) > SHOWN) "Your profile appears after the first 20; the rest keep improving it." else null

    fun eta(seconds: Int?): String {
        if (seconds == null) return "Working…"
        if (seconds < 90) return "about a minute left"
        if (seconds < 5400) return "about ${(seconds / 60.0).roundToInt()} minutes left"
        val hours = (seconds / 3600.0).roundToInt()
        return "about $hours ${TrainText.plural(hours, "hour")} left"
    }

    fun step(state: WeaknessStepState): String = when (state) {
        WeaknessStepState.Done -> "done"
        WeaknessStepState.Run -> "in progress"
        WeaknessStepState.Wait -> "waiting"
    }

    /** What TalkBack says: at the quarters only. */
    fun announcement(pct: Int): String = when (val quarter = pct / 25 * 25) {
        0 -> ""
        100 -> "Your profile is ready"
        else -> "Profile $quarter% built"
    }

    /** What the bar shows right after "Retry", as the server will say it. */
    fun startPct(analysed: Int): Int {
        val done = minOf(100, 100 * minOf(analysed, SHOWN) / SHOWN)
        return (15 + 0.7 * done + if (done >= 100) 1 else 0).roundToInt()
    }

    // Ready

    fun updating(updating: WeaknessUpdating): String = if (updating.newGames > 0) {
        "Updating with ${updating.newGames} new ${TrainText.plural(updating.newGames, "game")}…"
    } else {
        "Updating…"
    }

    fun listLabel(profile: Weakness): String {
        val count = profile.top.size
        val band = profile.band
        return when {
            profile.listMode == WeaknessListMode.MostFrequent -> "Most frequent in your games, by count · per 100 moves"
            profile.listMode == WeaknessListMode.VsBand && band != null -> "Top $count by points lost · per 100 moves vs ${band.label}"
            else -> "Top $count by points lost · per 100 moves"
        }
    }

    fun number(value: Double): String = String.format(Locale.US, "%.1f", value)

    /** Both bars of every row share one scale. */
    fun scale(rows: List<WeaknessRow>): Double = maxOf(1.0, 1.15 * (rows.maxOfOrNull { maxOf(it.you, it.band ?: 0.0) } ?: 0.0))

    fun spoken(row: WeaknessRow, hasBand: Boolean): String {
        val band = row.band?.takeIf { hasBand }?.let { ", rating band ${number(it)}" }.orEmpty()
        val trend = if (row.trendLabel.isEmpty()) "" else " ${row.trendLabel}."
        return "${row.rank}. ${row.label}. You ${number(row.you)} per 100 moves$band.$trend"
    }

    fun drill(row: WeaknessRow): String = if (row.inBank > 0) "Drill · ${row.inBank} in Bank" else "Drill"

    fun more(profile: Weakness): String? {
        val n = profile.more.size
        if (n == 0 || profile.listMode == WeaknessListMode.MostFrequent) return null
        return "$n more ${TrainText.plural(n, "pattern")} found. All ${n + profile.top.size} have drills."
    }

    fun phase(row: PhaseScore): String {
        val you = row.you ?: return "Not enough moves yet"
        return row.band?.let { "You $you · band $it" } ?: "You $you"
    }

    fun opening(note: OpeningNote?): String? = when (note) {
        OpeningNote.MostPlayed -> "Most played"
        OpeningNote.MostPointsLost -> "Most points lost"
        OpeningNote.BestScore -> "Best score"
        OpeningNote.Unknown, null -> null
    }
}

/** What a drill will hold, before the server builds it (`packages/training/src/weakness/drill.ts`). */
@Immutable
internal data class DrillPreview(
    val own: Int,
    val puzzles: Int,
    /** Matched puzzles fill it up. */
    val mixes: Boolean,
    /** "6 from your games + 4 matched Lichess puzzles near 1512" */
    val line: String,
    /** Why the choice of puzzles is not open. */
    val lock: String?,
) {
    val total: Int get() = own + puzzles
    val button: String
        get() = if (total == 0) "Start Drill" else "Start Drill · $total ${TrainText.plural(total, "Position")} · ~${maxOf(1, (total * 0.5).roundToInt())} min"

    companion object {
        val Sizes = listOf(10, 20)
        private const val TIME_PRESSURE = "rc:timePressure"

        fun of(row: WeaknessRow, size: Int, mix: Boolean, rating: Int?): DrillPreview {
            val mixes = row.matchable && (mix || row.inBank == 0)
            val own = if (mixes) minOf((size * 0.6).roundToInt(), row.inBank) else minOf(row.inBank, size)
            val puzzles = if (mixes) size - own else 0
            val matched = "$puzzles matched Lichess ${TrainText.plural(puzzles, "puzzle")} ${rating?.let { "near $it" } ?: "at your level"}"
            return DrillPreview(
                own,
                puzzles,
                mixes,
                line = when {
                    own + puzzles == 0 -> "No positions to drill yet. They’re added as your games are reviewed."
                    !mixes -> "$own from your games only (${row.inBank} in your bank)"
                    own == 0 -> matched
                    else -> "$own from your games + $matched"
                },
                lock = when {
                    row.pattern == TIME_PRESSURE -> "Matched puzzles have no clock, so this drill uses your own positions only"
                    !row.matchable -> "No matching puzzles for this pattern"
                    row.inBank == 0 ->
                        "None of your ${row.noun?.let { "$it " }.orEmpty()}positions are in your bank; this drill uses matched puzzles"
                    else -> null
                },
            )
        }
    }
}
