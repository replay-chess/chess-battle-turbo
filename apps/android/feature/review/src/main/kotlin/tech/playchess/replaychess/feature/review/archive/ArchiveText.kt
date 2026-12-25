package tech.playchess.replaychess.feature.review.archive

import tech.playchess.replaychess.core.data.api.GamesFilter as ServerFilter
import tech.playchess.replaychess.core.data.model.AccountProvider
import tech.playchess.replaychess.core.data.model.AnalysisStatus
import tech.playchess.replaychess.core.data.model.GameOpponent
import tech.playchess.replaychess.core.data.model.GameOrigin
import tech.playchess.replaychess.core.data.model.GameResult
import tech.playchess.replaychess.core.data.model.GameRow
import tech.playchess.replaychess.core.data.model.ImportRun
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.route.GameResultFilter
import tech.playchess.replaychess.core.data.route.GameSource
import tech.playchess.replaychess.core.data.route.GamesFilter
import tech.playchess.replaychess.core.data.route.SpeedFilter
import tech.playchess.replaychess.core.designsystem.component.RcTone
import kotlin.math.abs

/** The words of My Games (`08` section 12). */
internal object ArchiveText {
    /** The second line of a row. [isBusy]: a spinner stands before it. */
    data class Note(val text: String, val isBusy: Boolean = false)

    fun note(row: GameRow): Note = when (row.analysisStatus) {
        AnalysisStatus.Done -> Note(row.headline?.takeIf { it.isNotEmpty() } ?: row.accuracy?.let { "Reviewed · accuracy $it" } ?: "Reviewed")
        AnalysisStatus.Queued, AnalysisStatus.Running -> Note("Analysing", isBusy = true)
        AnalysisStatus.Failed -> Note("Analysis paused")
        AnalysisStatus.Skipped -> Note("Too short to review")
        AnalysisStatus.None, AnalysisStatus.Unknown -> Note("Not reviewed yet")
    }

    fun rating(opponent: GameOpponent): String? = opponent.rating?.let { "$it${if (opponent.provisional) "?" else ""}" }

    /** "+8", "−6", "0", "—" */
    fun delta(value: Int?): String = when {
        value == null -> "—"
        value > 0 -> "+$value"
        value < 0 -> "−${-value}"
        else -> "0"
    }

    fun result(result: GameResult): Pair<String, RcTone> = when (result) {
        GameResult.Win -> "Win" to RcTone.Good
        GameResult.Loss -> "Loss" to RcTone.Bad
        GameResult.Draw, GameResult.Unknown -> "Draw" to RcTone.Neutral
    }

    /** One sentence for TalkBack. */
    fun spoken(row: GameRow): String = buildList {
        add("${result(row.result).first} against ${row.opponent.name}${row.opponent.rating?.let { ", $it" }.orEmpty()}")
        add(note(row).text.replace(" · ", ", "))
        if (row.playedAtLabel.isNotEmpty()) add(row.playedAtLabel)
        row.ratingDelta?.takeIf { it != 0 }?.let { add("Rating ${if (it > 0) "plus" else "minus"} ${abs(it)}") }
    }.joinToString(". ")

    fun source(source: GameSource?): String = when (source) {
        null -> "All"
        GameSource.Replay -> "Replay Chess"
        GameSource.ChessCom -> "Chess.com"
        GameSource.Lichess -> "Lichess"
    }

    fun result(result: GameResultFilter): String = when (result) {
        GameResultFilter.Win -> "Wins"
        GameResultFilter.Loss -> "Losses"
        GameResultFilter.Draw -> "Draws"
    }

    /** "Show 24 Games" */
    fun showButton(total: Int?): String = if (total == null) "Show Games" else "Show $total ${if (total == 1) "Game" else "Games"}"

    /** "Importing from Chess.com · 212 / 480" */
    fun importing(run: ImportRun): String {
        val site = if (run.provider == AccountProvider.Lichess) "Lichess" else "Chess.com"
        return "Importing from $site" + run.total?.let { " · ${run.imported} / $it" }.orEmpty()
    }

    enum class Way(val label: String) {
        Play("Play a Game"),
        Import("Import from Chess.com"),
        Link("Link Account"),
        ClearSearch("Clear Search"),
        ClearFilters("Clear Filters"),
    }

    /** Why the list is empty, and what helps. Only the page of somebody without any game has a [title]. */
    data class Empty(val title: String?, val body: String, val way: Way? = null, val other: Way? = null)

    fun empty(filter: GamesFilter, isLinked: Boolean, canImport: Boolean): Empty {
        val source = filter.source
        val search = filter.query
        val rest = filter.copy(source = null)
        return when {
            filter == GamesFilter() -> Empty(
                "No games yet",
                if (canImport) "Play or import games. Every game you finish gets a coach review here." else "Play a game and the coach reviews it here.",
                Way.Play,
                Way.Import.takeIf { canImport },
            )
            source == GameSource.Replay && rest == GamesFilter() ->
                Empty(null, "No Replay Chess games yet. Play a game and the coach reviews it here.", Way.Play)
            source != null && rest == GamesFilter() ->
                if (isLinked) {
                    Empty(null, "No ${source(source)} games yet. They appear here as they import.")
                } else {
                    Empty(null, "No ${source(source)} games yet. Link your account to import them.", Way.Link.takeIf { canImport })
                }
            search != null && rest.copy(query = null) == GamesFilter() -> Empty(null, "No games match “$search”.", Way.ClearSearch)
            else -> Empty(null, "No games match these filters.", Way.ClearFilters)
        }
    }
}

/** What the Filter button counts and the chips show: not the search, not the tab. */
internal sealed interface FilterChip {
    val label: String

    data class Result(val result: GameResultFilter) : FilterChip {
        override val label = ArchiveText.result(result)
    }

    data class Speed(val speed: SpeedFilter) : FilterChip {
        override val label = speed.name
    }

    data object Moments : FilterChip {
        override val label = "With moments"
    }

    data object Arena : FilterChip {
        override val label = "One arena"
    }
}

internal val GamesFilter.chips: List<FilterChip>
    get() = buildList {
        results.forEach { add(FilterChip.Result(it)) }
        speeds.forEach { add(FilterChip.Speed(it)) }
        if (withMoments) add(FilterChip.Moments)
        if (tournament != null) add(FilterChip.Arena)
    }

internal fun GamesFilter.without(chip: FilterChip): GamesFilter = when (chip) {
    is FilterChip.Result -> copy(results = results - chip.result)
    is FilterChip.Speed -> copy(speeds = speeds - chip.speed)
    FilterChip.Moments -> copy(withMoments = false)
    FilterChip.Arena -> copy(tournament = null)
}

internal fun GamesFilter.withoutChips(): GamesFilter = GamesFilter(query = query, source = source)

/** The lists of a filter stay in the order of their enum, so that equal filters are equal values. */
internal fun GamesFilter.toggle(speed: SpeedFilter): GamesFilter =
    copy(speeds = SpeedFilter.entries.filter { (it in speeds) != (it == speed) })

/** The search as the server takes it: 2 to 40 characters, else none. */
internal fun searchOf(text: String): String? = text.trim().take(40).trim().takeIf { it.length >= 2 }

/** The same filter in the words of the endpoint. */
internal fun GamesFilter.asked() = ServerFilter(
    search = query,
    results = results.mapTo(mutableSetOf()) { result ->
        when (result) {
            GameResultFilter.Win -> GameResult.Win
            GameResultFilter.Loss -> GameResult.Loss
            GameResultFilter.Draw -> GameResult.Draw
        }
    },
    timeClasses = speeds.mapTo(mutableSetOf()) { speed ->
        when (speed) {
            SpeedFilter.Bullet -> TimeClass.Bullet
            SpeedFilter.Blitz -> TimeClass.Blitz
            SpeedFilter.Rapid -> TimeClass.Rapid
            SpeedFilter.Classical -> TimeClass.Classical
        }
    },
    sources = when (source) {
        null -> emptySet()
        GameSource.Replay -> setOf(GameOrigin.Replay)
        GameSource.ChessCom -> setOf(GameOrigin.ChessCom)
        GameSource.Lichess -> setOf(GameOrigin.Lichess)
    },
    withMoments = withMoments,
    tournament = tournament,
)
