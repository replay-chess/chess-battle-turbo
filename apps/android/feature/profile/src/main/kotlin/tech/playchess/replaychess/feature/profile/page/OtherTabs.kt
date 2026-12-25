package tech.playchess.replaychess.feature.profile.page

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.data.model.PhaseAccuracy
import tech.playchess.replaychess.core.data.model.PlayerStats
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.ProfileTab
import tech.playchess.replaychess.core.designsystem.chart.RcBarRow
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcSegmented
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcStatGrid
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.profile.ProfileText
import tech.playchess.replaychess.feature.profile.title
import tech.playchess.replaychess.feature.profile.ui.PartError
import tech.playchess.replaychess.feature.profile.ui.TextLink
import tech.playchess.replaychess.feature.profile.ui.onPage
import kotlin.math.roundToInt

// Games

internal fun LazyListScope.games(state: ProfileState, actions: ProfileActions) {
    val games = state.games
    val rows = games.rows
    item("outcome") {
        RcSegmented(
            Outcome.entries.map { RcOption(it, it.title) }, games.outcome, actions.list, "Results",
            Modifier.onPage().padding(top = RcSpacing.s16),
        )
    }
    item("count") {
        val navigator = LocalNavigator.current
        // At the largest text sizes the link goes below the count.
        FlowRow(
            Modifier.onPage().fillMaxWidth().heightIn(min = RcSize.touchTarget), horizontalArrangement = Arrangement.SpaceBetween,
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            RcText(countOf(games), RcTextRole.Overline, Modifier.padding(top = RcSpacing.s8, end = RcSpacing.s16, bottom = RcSpacing.s8), color = RcTheme.colors.textSoft)
            if (state.isOwn && state.isMember) TextLink("Filters and Export", { navigator.push(AppRoute.Games()) })
        }
    }
    when {
        rows == null && games.failed -> item("games-failed") { PartError({ actions.list(games.outcome) }, Modifier.onPage()) }
        rows == null -> item("games-loading") { RcSkeletonRegion(Modifier.onPage(), "Loading games") { SkeletonRows() } }
        rows.isEmpty() && games.outcome == Outcome.All -> item("no-games") { NoGames(state, Modifier.onPage()) }
        rows.isEmpty() -> item("no-match") {
            RcEmptyCard(
                "No Games Match", "Clear the filter to see all games.", Modifier.onPage(), RcIcon.Filter,
                action = RcAction("Show All Games") { actions.list(Outcome.All) },
            )
        }
        else -> {
            itemsIndexed(rows, { _, row -> "game:${row.ref}" }) { index, row ->
                ProfileGameRow(row, state.isOwn, state.signedIn, Modifier.onPage(), first = index == 0)
            }
            when {
                games.failed -> item("more-failed") { PartError(actions.moreGames, Modifier.onPage(), "Couldn’t load more games.") }
                games.cursor != null -> item("more") {
                    LaunchedEffect(games.cursor) { actions.moreGames() }
                    Box(Modifier.onPage().heightIn(min = RcSize.rowHub), contentAlignment = Alignment.Center) { RcSpinner() }
                }
            }
        }
    }
}

internal fun countOf(games: GamesList): String {
    val rows = games.rows.orEmpty()
    val total = games.total
    return when {
        rows.isEmpty() -> ""
        total == null || total <= rows.size -> ProfileText.count(rows.size, "game")
        else -> "${rows.size} of ${ProfileText.number(total)}"
    }
}

// Stats

internal fun LazyListScope.stats(state: ProfileState, actions: ProfileActions) {
    item("stats-pool") {
        Column(Modifier.onPage().padding(top = RcSpacing.s16), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            RcOverline("${state.pool.title} · last 90 days")
            PoolChoice(state, actions)
        }
    }
    val place = Modifier.padding(top = RcSpacing.s16)
    when (val part = state.stats[state.pool]) {
        is Part.Loaded -> if (part.value.enough) {
            item("stats") { Stats(part.value, state, Modifier.onPage().then(place)) }
        } else {
            item("stats-few") { FewGames(state, Modifier.onPage().then(place)) }
        }
        Part.Failed -> item("stats-failed") { PartError({ actions.openTab(ProfileTab.Stats) }, Modifier.onPage()) }
        Part.Loading, null -> item("stats-loading") {
            RcSkeletonRegion(Modifier.onPage().then(place), "Loading stats") {
                Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                    listOf(72.dp, 120.dp, 170.dp).forEach { RcSkeleton(Modifier.fillMaxWidth().height(it)) }
                }
            }
        }
    }
}

@Composable
private fun FewGames(state: ProfileState, modifier: Modifier) {
    val navigator = LocalNavigator.current
    val pool = state.pool.key
    RcEmptyCard(
        "Not Enough Games Yet",
        if (state.isOwn) "Play 5 rated $pool games to see your stats." else "Stats appear after 5 rated $pool games.",
        modifier,
        icon = RcIcon.Leader,
        action = if (state.isOwn) RcAction("Play a Game") { navigator.switchTab(AppTab.Play) } else null,
    )
}

@Composable
private fun Stats(stats: PlayerStats, state: ProfileState, modifier: Modifier) =
    Column(modifier.testTag("profile-stats"), verticalArrangement = Arrangement.spacedBy(RcSpacing.s20)) {
        val colors = RcTheme.colors
        stats.statLine?.let { RcText(it, RcTextRole.BodyLarge, color = colors.text) }
        ResultTiles(
            listOf(
                Triple("Games", stats.games, colors.text),
                Triple("Won", stats.wins, colors.good),
                Triple("Drawn", stats.draws, colors.text),
                Triple("Lost", stats.losses, colors.bad),
            ),
        )
        Phases(stats)
        Highlights(stats, state)
        Colours(stats, state.isOwn)
    }

@Composable
private fun Phases(stats: PlayerStats) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
    RcOverline("Accuracy by phase")
    Phase("Opening", stats.phases.opening)
    Phase("Middlegame", stats.phases.middlegame)
    Phase("Endgame", stats.phases.endgame)
    val notes = listOfNotNull(
        stats.band?.takeIf { it.label.isNotEmpty() }?.let { "Ochre tick: average for ${it.label}." },
        stats.pendingAnalysis.takeIf { it > 0 }?.let { "Analysing ${ProfileText.count(it, "game")}…" },
    )
    notes.forEach { RcText(it, RcTextRole.Ui, color = RcTheme.colors.textSoft) }
}

@Composable
private fun Phase(name: String, phase: PhaseAccuracy) {
    val value = phase.you?.let { "${it.roundToInt()}%" }
    RcBarRow(
        name,
        ((phase.you ?: 0.0) / 100).toFloat(),
        value ?: "—",
        mark = phase.band?.let { (it / 100).toFloat() },
        markText = phase.band?.let { "average ${it.roundToInt()}%" },
    )
}

@Composable
private fun Highlights(stats: PlayerStats, state: ProfileState) {
    val navigator = LocalNavigator.current
    val best = stats.highlights
    val rows: List<@Composable (Boolean) -> Unit> = listOfNotNull(
        best.highest?.let { highest -> { last -> FactRow("Highest rating", "${highest.rating}", ProfileText.day(highest.at), last = last) } },
        best.bestWin?.let { win ->
            { last ->
                FactRow("Best win", "${win.rating}", win.opponent, last = last) { navigator.openGame(win.gameRef, state.isOwn, state.signedIn) }
            }
        },
        best.bestStreak?.takeIf { it.n > 1 }?.let { streak ->
            { last -> FactRow("Best win streak", "${streak.n}", ProfileText.day(streak.to), last = last) }
        },
        best.avgOpponent?.let { average -> { last -> FactRow("Average opponent", "$average", null, last = last) } },
    )
    if (rows.isEmpty()) return
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
        RcOverline("Highlights")
        Column { rows.forEachIndexed { index, row -> row(index == rows.lastIndex) } }
    }
}

@Composable
private fun Colours(stats: PlayerStats, isOwn: Boolean) {
    val white = stats.byColour.whiteScorePct
    val black = stats.byColour.blackScorePct
    if (white == null && black == null) return
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcOverline("By colour")
        RcStatGrid(tiles = listOf((white?.let { "$it%" } ?: "—") to "White", (black?.let { "$it%" } ?: "—") to "Black"))
        RcText(
            if (isOwn) "Your score with each colour: wins plus half the draws." else "Score with each colour: wins plus half the draws.",
            RcTextRole.Ui,
            color = RcTheme.colors.textSoft,
        )
    }
}

// Milestones

internal fun LazyListScope.milestones(state: ProfileState, actions: ProfileActions) {
    val place = Modifier.padding(top = RcSpacing.s16)
    when (val part = state.milestones) {
        Part.Loading, null -> item("milestones-loading") {
            RcSkeletonRegion(Modifier.onPage().then(place), "Loading milestones") { SkeletonRows() }
        }
        Part.Failed -> item("milestones-failed") { PartError({ actions.openTab(ProfileTab.Milestones) }, Modifier.onPage()) }
        is Part.Loaded -> {
            val all = part.value
            if (all.achieved.isEmpty()) {
                item("milestones-none") {
                    RcText(
                        if (state.isOwn) "Your first milestones appear after your first reviewed game." else "No milestones yet.",
                        RcTextRole.ButtonSecondary,
                        Modifier.onPage().then(place),
                        color = RcTheme.colors.textSoft,
                    )
                }
            }
            itemsIndexed(all.achieved, { _, item -> "milestone:${item.id}" }) { index, item ->
                MilestoneRow(item, state.signedIn, Modifier.onPage().padding(top = if (index == 0) RcSpacing.s16 else RcSpacing.s8))
            }
            if (all.next.isNotEmpty()) {
                item("milestones-next") { RcOverline("Next", Modifier.onPage().padding(top = RcSpacing.s24)) }
                items(all.next, { "next:${it.id}" }) {
                    MilestoneRow(it, state.signedIn, Modifier.onPage().padding(top = RcSpacing.s8))
                }
            }
        }
    }
}
