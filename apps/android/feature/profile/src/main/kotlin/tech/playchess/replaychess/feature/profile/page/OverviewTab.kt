package tech.playchess.replaychess.feature.profile.page

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.data.model.HeadToHead
import tech.playchess.replaychess.core.data.model.PlayerProfile
import tech.playchess.replaychess.core.data.model.PlayerRelation
import tech.playchess.replaychess.core.data.model.ProfileOverview
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.ProfileTab
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.designsystem.chart.RcRatingChart
import tech.playchess.replaychess.core.designsystem.chart.rcSigned
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcSegmented
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.profile.ProfileText
import tech.playchess.replaychess.feature.profile.chart
import tech.playchess.replaychess.feature.profile.title
import tech.playchess.replaychess.feature.profile.ui.PartError
import tech.playchess.replaychess.feature.profile.ui.PartHeader
import tech.playchess.replaychess.feature.profile.ui.onPage

private val ChartHeight = 104.dp

internal fun LazyListScope.overview(state: ProfileState, profile: PlayerProfile, onTab: (ProfileTab) -> Unit, actions: ProfileActions) {
    val overview = profile.overview
    item("rating") { RatingCard(state, profile, actions, Modifier.onPage().padding(top = RcSpacing.s16)) }
    if (state.showsWeakness) {
        item("weakness") {
            val navigator = LocalNavigator.current
            RcButton(
                "See Weakness Profile",
                { navigator.push(AppRoute.WeaknessProfile()) },
                Modifier.onPage().padding(top = RcSpacing.s12),
                size = RcButtonSize.Large,
                trailingIcon = RcIcon.Forward,
            )
        }
    }
    val viewer = state.viewer
    if (!state.isSelf && viewer?.relation == PlayerRelation.Member) {
        item("h2h") { Together(state.name, viewer.h2h, Modifier.onPage().padding(top = RcSpacing.s20)) }
    }
    recentGames(state, profile, onTab)
    if (state.isOwn && overview != null) item("strengths") { Strengths(overview, Modifier.onPage().padding(top = RcSpacing.s20)) }
    if (state.isOwn && profile.states.notLinked) item("history") { BringHistory(Modifier.onPage().padding(top = RcSpacing.s12)) }
    val milestones = overview?.milestones.orEmpty().take(SHOWN_MILESTONES)
    if (milestones.isNotEmpty()) {
        item("milestones") {
            PartHeader("Milestones", "See All", { onTab(ProfileTab.Milestones) }, Modifier.onPage().padding(top = RcSpacing.s12))
        }
        itemsIndexed(milestones, { _, item -> "overview:${item.id}" }) { index, item ->
            MilestoneRow(item, state.signedIn, Modifier.onPage().padding(top = if (index == 0) 0.dp else RcSpacing.s8))
        }
    }
}

private const val SHOWN_MILESTONES = 3

private fun LazyListScope.recentGames(state: ProfileState, profile: PlayerProfile, onTab: (ProfileTab) -> Unit) {
    val rows = profile.overview?.recentGames.orEmpty()
    if (rows.isEmpty()) {
        item("no-games") { NoGames(state, Modifier.onPage().padding(top = RcSpacing.s16), offerImport = profile.states.notLinked) }
        return
    }
    item("recent") {
        val all = profile.player.gamesTotal?.let { "All ${ProfileText.number(it)}" } ?: "All"
        PartHeader("Recent Games", all, { onTab(ProfileTab.Games) }, Modifier.onPage().padding(top = RcSpacing.s12))
    }
    itemsIndexed(rows, { _, row -> "recent:${row.ref}" }) { index, row ->
        ProfileGameRow(row, state.isOwn, state.signedIn, Modifier.onPage(), first = index == 0)
    }
}

@Composable
internal fun NoGames(state: ProfileState, modifier: Modifier = Modifier, offerImport: Boolean = false) {
    val navigator = LocalNavigator.current
    RcEmptyCard(
        "No Games Yet",
        if (state.isOwn) "Your games appear here after you play or import them." else "Finished games appear here.",
        modifier,
        icon = RcIcon.MoveList,
        action = if (state.isOwn) RcAction("Play a Game") { navigator.switchTab(AppTab.Play) } else null,
        link = if (state.isOwn && offerImport) {
            RcAction("Import from Chess.com") { navigator.push(AppRoute.SettingsDetail(SettingsSection.Connected)) }
        } else {
            null
        },
    )
}

@Composable
private fun RatingCard(state: ProfileState, profile: PlayerProfile, actions: ProfileActions, modifier: Modifier) {
    val colors = RcTheme.colors
    val pool = state.pool
    val rating = profile.player.ratings[pool.key]
    val part = state.ratings[pool]
    val history = part.value
    val spoken = if (rating == null) "No ${pool.title} rating yet" else "${pool.title} rating ${rating.rating}, peak ${rating.peak}"
    RcCard(modifier, padding = RcSpacing.cardPaddingCompact, gap = RcSpacing.s12) {
        FlowRow(
            Modifier.clearAndSetSemantics { contentDescription = spoken },
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
        ) {
            val number = rating?.let { ProfileText.rating(it.rating, it.provisional) } ?: "—"
            RcText(number, RcTextRole.StatNumber, Modifier.alignByBaseline(), color = colors.text)
            if (rating != null) {
                val change = history?.delta?.let { " · 90 days ${rcSigned(it)}" }.orEmpty()
                RcText("Peak ${rating.peak}$change", RcTextRole.Overline, Modifier.alignByBaseline(), color = colors.textSoft)
            }
        }
        PoolChoice(state, actions)
        when {
            history != null -> RcRatingChart(
                if (profile.states.newUser) emptyList() else history.chart(), history.aria, height = ChartHeight,
                emptyText = emptyChart(state.isOwn),
            )
            part == Part.Failed -> PartError({ actions.openTab(ProfileTab.Overview) }, text = "Couldn’t load the rating.")
            profile.states.newUser || rating == null -> RcRatingChart(emptyList(), "", height = ChartHeight, emptyText = emptyChart(state.isOwn))
            else -> RcSkeletonRegion { RcSkeleton(Modifier.fillMaxWidth().height(ChartHeight)) }
        }
    }
}

private fun emptyChart(isOwn: Boolean) = if (isOwn) "Play 5 rated games to see your rating trend" else "Not enough rated games for a trend"

@Composable
internal fun PoolChoice(state: ProfileState, actions: ProfileActions, modifier: Modifier = Modifier) = RcSegmented(
    state.pools.map { RcOption(it, it.title) }, state.pool, actions.choosePool, "Time control", modifier.fillMaxWidth(),
)

/** What the two have played against each other. */
@Composable
private fun Together(name: String, games: HeadToHead?, modifier: Modifier) {
    val colors = RcTheme.colors
    val navigator = LocalNavigator.current
    Column(modifier, verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcOverline("You vs $name")
        if (games == null || games.wins + games.draws + games.losses == 0) {
            RcText("You haven’t played each other yet.", RcTextRole.ButtonSecondary, color = colors.textSoft)
            return@Column
        }
        ResultTiles(
            listOf(
                Triple("Wins", games.wins, colors.good),
                Triple("Draws", games.draws, colors.text),
                Triple("Losses", games.losses, colors.bad),
            ),
            Modifier.clearAndSetSemantics { contentDescription = "You against $name: ${ProfileText.score(games)}" },
        )
        games.last?.let { last ->
            if (last.summary.isNotEmpty()) RcText(last.summary, RcTextRole.Overline, color = colors.textSoft)
            RcButton(
                "Review Your Last Game Together",
                { if (last.href.isEmpty() || !navigator.open(last.href)) navigator.push(AppRoute.Review(last.gameRef)) },
                Modifier.fillMaxWidth(),
                RcButtonVariant.Secondary,
            )
        }
    }
}

/** The coach's view of the person's own games. */
@Composable
private fun Strengths(overview: ProfileOverview, modifier: Modifier) = RcCard(modifier, gap = RcSpacing.s12) {
    val colors = RcTheme.colors
    RcText("Strengths and Weaknesses", RcTextRole.Button, Modifier.semantics { heading() }, color = colors.text)
    val facts = overview.strengths
    if (facts != null) {
        Fact("Costs you most", facts.costsMost)
        Fact("Under 2 minutes", facts.clock)
        Fact("Strength", facts.strength)
        return@RcCard
    }
    val needed = overview.strengthsProgress.needed
    val done = overview.strengthsProgress.analysed.coerceAtMost(needed)
    RcText("After $needed analysed games the coach tells you what costs you points.", RcTextRole.ButtonSecondary, color = colors.textSoft)
    RcProgressBar(done / needed.coerceAtLeast(1).toFloat(), "$done of $needed games analysed")
    RcText("$done / $needed so far", RcTextRole.Axis, Modifier.clearAndSetSemantics {}, color = colors.textSoft)
}

@Composable
private fun Fact(title: String, text: String) {
    if (text.isEmpty()) return
    Column(Modifier.semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
        RcOverline(title, heading = false)
        RcText(ProfileText.sentence(text), RcTextRole.ButtonSecondary, color = RcTheme.colors.text)
    }
}

@Composable
private fun BringHistory(modifier: Modifier) = RcCard(modifier, gap = RcSpacing.s12) {
    val navigator = LocalNavigator.current
    RcText("Bring Your History", RcTextRole.Button, Modifier.semantics { heading() }, color = RcTheme.colors.text)
    RcText(
        "Link Chess.com or Lichess and the coach reads every game you have played there.",
        RcTextRole.ButtonSecondary,
        color = RcTheme.colors.textSoft,
    )
    RcButton(
        "Link an Account", { navigator.push(AppRoute.SettingsDetail(SettingsSection.Connected)) },
        variant = RcButtonVariant.Secondary,
    )
}
