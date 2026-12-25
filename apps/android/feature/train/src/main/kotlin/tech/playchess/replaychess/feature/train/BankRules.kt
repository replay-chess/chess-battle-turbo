package tech.playchess.replaychess.feature.train

import androidx.compose.runtime.Immutable
import tech.playchess.replaychess.core.data.model.BankCounts
import tech.playchess.replaychess.core.data.model.BankPage
import tech.playchess.replaychess.core.data.model.BankQueryFilter
import tech.playchess.replaychess.core.data.model.BankRow
import tech.playchess.replaychess.core.data.model.BankStart
import tech.playchess.replaychess.core.data.model.BankState
import tech.playchess.replaychess.core.data.model.forNewSession
import tech.playchess.replaychess.core.data.route.BankFilter
import tech.playchess.replaychess.core.data.route.BankView
import kotlin.math.roundToInt

internal val BankFilter.count: Int get() = listOfNotNull(theme, phase, source).size

internal fun BankFilter.matches(row: BankRow): Boolean =
    (theme == null || row.theme.key == theme) && (phase == null || row.phase == phase) && (source == null || row.source == source)

/** Rows under one band. A null [title] has no band. */
@Immutable
internal data class BankSection(val title: String?, val rows: List<BankRow>)

/** The big button of the bank. */
@Immutable
internal sealed interface BankButton {
    val title: String

    data class Resume(val ref: String, override val title: String) : BankButton

    data class Start(val filter: BankQueryFilter?, val isPractice: Boolean, override val title: String) : BankButton
}

/** The list rules of `apps/web/components/train/bank/model.ts`. */
internal object BankRules {
    /** A session holds no more. */
    private const val MAX_CARDS = 20

    fun minutes(count: Int): Int = maxOf(1, (0.75 * count).roundToInt())

    /** The head after rows that this phone has just taken out. */
    fun without(removed: Set<String>, page: BankPage): BankPage {
        if (removed.isEmpty()) return page
        val gone = page.rows.filter { it.cardRef in removed }
        if (gone.isEmpty()) return page
        val due = gone.count { it.isDue }
        val old = page.counts
        val raw = (old.dueRaw - due).coerceAtLeast(0)
        val counts = old.copy(all = (old.all - gone.size).coerceAtLeast(0), dueRaw = raw, due = minOf(old.due, raw))
        return page.copy(
            rows = page.rows - gone.toSet(),
            counts = counts,
            state = when {
                counts.all == 0 -> BankState.Empty
                counts.due == 0 && due > 0 && page.state == BankState.Default -> BankState.CaughtUp
                else -> page.state
            },
        )
    }

    fun sections(rows: List<BankRow>, tab: BankView, counts: BankCounts, isFiltered: Boolean): List<BankSection> {
        val (due, later) = rows.partition { it.isDue }
        val raw = if (isFiltered) due.size else maxOf(counts.dueRaw, due.size)
        val today = minOf(raw, counts.due)
        val capped = if (raw > today) "Due · $raw · $today today, ${raw - today} on later days" else null
        if (tab == BankView.Due) return if (due.isEmpty()) emptyList() else listOf(BankSection(capped, due))
        val laterCount = if (isFiltered) later.size else maxOf(later.size, counts.all - counts.dueRaw)
        return listOf(BankSection(capped ?: "Due today · $raw", due), BankSection("Scheduled later · $laterCount", later)).filter { it.rows.isNotEmpty() }
    }

    /** The five cases of 07 section 5.3. */
    fun button(page: BankPage, pool: List<BankRow>, tab: BankView, filter: BankFilter): BankButton? {
        val due = pool.count { it.isDue }
        if (filter.isEmpty && due > 0) {
            when (val start = page.start) {
                is BankStart.Resume -> if (start.remaining > 0) {
                    return BankButton.Resume(start.ref, "Continue Review · ${start.remaining} Left · ~${minutes(start.remaining)} min")
                }
                is BankStart.New -> if (start.n > 0) {
                    return BankButton.Start(null, isPractice = false, "Review ${start.n} Due · ~${minutes(start.n)} min")
                }
                else -> Unit
            }
        }
        val today = minOf(due, page.counts.due)
        if (!filter.isEmpty && today > 0) {
            return BankButton.Start(filter.forNewSession(), isPractice = false, "Review $today Due · ~${minutes(today)} min")
        }
        val visible = if (tab == BankView.Due) due else pool.size
        if (visible == 0) return null
        val why = if (due == 0) "Nothing Due" else "Cap Reached"
        val count = minOf(visible, MAX_CARDS)
        val title = if (count == 1) "Drill This Position · $why" else "Drill These $count · $why"
        return BankButton.Start(filter.forNewSession(), isPractice = true, title)
    }
}

internal object BankText {
    /** The tags of the head: the text, and whether it is filled with ink. */
    fun tags(page: BankPage): List<Pair<String, Boolean>> {
        val counts = page.counts
        val due = if (counts.dueRaw > counts.due) "${counts.due} today · ${counts.dueRaw} due" else "${counts.due} due today"
        return listOfNotNull(
            due to (counts.due > 0),
            if (page.state != BankState.Default) "${counts.all} in bank" to false else null,
            page.nextBatch?.let { "Next batch ${it.whenLabel ?: "at ${it.atLabel}"}" to false },
        )
    }

    fun played(row: BankRow): String = "You played ${row.playedSan}"

    fun game(row: BankRow): String = "vs ${row.opponent} · ${row.playedAtLabel} · move ${row.moveNo}"

    fun board(row: BankRow): String = "${row.theme.label} position from your game vs ${row.opponent}, move ${row.moveNo}"

    fun spoken(row: BankRow): String {
        val next = if (row.isDue) "due" else row.nextLabel?.let { "next $it" } ?: "scheduled"
        return "${row.theme.label}, $next. ${played(row)}, ${TrainText.grade(row.judgement).label}. ${game(row)}. Mastery ${row.mastery} of 5."
    }

    fun caughtUp(page: BankPage): String {
        val counts = page.counts
        val done = (counts.cap ?: 0) - counts.capRemaining
        val today = if (done > 0) "You reviewed today’s $done ${TrainText.plural(done, "position")}." else "Nothing is due today."
        val next = page.nextBatch
        return when {
            next != null -> "$today The next batch of ${next.count} arrives ${next.whenLabel ?: "at ${next.atLabel}"}."
            counts.dueRaw > counts.due -> "$today ${counts.dueRaw - counts.due} more wait for tomorrow."
            else -> today
        }
    }

    fun show(count: Int?): String = count?.let { "Show $it ${TrainText.plural(it, "Position")}" } ?: "Show Positions"
}
