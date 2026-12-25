package tech.playchess.replaychess.feature.tournaments.results

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.data.model.GameResult
import tech.playchess.replaychess.core.data.model.MyResultRow
import tech.playchess.replaychess.core.data.model.MyResults
import tech.playchess.replaychess.core.data.model.StandingRow
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.data.model.TournamentResults
import tech.playchess.replaychess.core.data.model.isoMillis
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonRow
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcPullToRefresh
import tech.playchess.replaychess.core.designsystem.component.RcSegmented
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.tournaments.support.ArenaCopy
import tech.playchess.replaychess.feature.tournaments.support.ArenaMissing
import tech.playchess.replaychess.feature.tournaments.support.FollowWays
import tech.playchess.replaychess.feature.tournaments.support.LoadFailed
import tech.playchess.replaychess.feature.tournaments.support.PersonAvatar
import tech.playchess.replaychess.feature.tournaments.support.ResultsCopy
import tech.playchess.replaychess.feature.tournaments.support.StandingRowView
import tech.playchess.replaychess.feature.tournaments.support.StandingsHead
import tech.playchess.replaychess.feature.tournaments.support.TWO_COLUMNS_FROM
import tech.playchess.replaychess.feature.tournaments.support.boxed
import tech.playchess.replaychess.feature.tournaments.support.isLargeText
import tech.playchess.replaychess.feature.tournaments.support.key

@Composable
internal fun TournamentResultsScreen(route: AppRoute.TournamentResults) {
    val model = hiltViewModel<TournamentResultsModel, TournamentResultsModel.Factory> { it.create(route) }
    val state by model.state.collectAsStateWithLifecycle()
    FollowWays(model.ways)
    LifecycleStartEffect(model) {
        model.load()
        onStopOrDispose {}
    }
    RcTopBarContent(title = "Results")
    when (val phase = state.phase) {
        ResultsPhase.Loading -> ResultsSkeleton()
        is ResultsPhase.Failed -> LoadFailed(phase.error, "the results", model::retry)
        ResultsPhase.Missing -> ArenaMissing(isInvite = false)
        is ResultsPhase.Ready -> RcPullToRefresh(
            model::reload,
            Modifier.fillMaxSize().background(RcTheme.colors.bg).testTag("results"),
        ) { ResultsPage(phase.results, state, model) }
    }
}

@Composable
internal fun ResultsPage(results: TournamentResults, state: TournamentResultsState, model: TournamentResultsModel) = BoxWithConstraints(
    Modifier.fillMaxSize(),
    Alignment.TopCenter,
) {
    val pool = results.tournament.clock.pool
    if (maxWidth >= TWO_COLUMNS_FROM) {
        Row(Modifier.widthIn(max = 1080.dp).padding(horizontal = RcSpacing.s16), Arrangement.spacedBy(RcSpacing.s16)) {
            Column(
                Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(vertical = RcSpacing.s16),
                Arrangement.spacedBy(RcSpacing.s12),
            ) {
                Header(results)
                Podium(results.podium)
                OwnResult(state.mine, pool, model)
                if (state.hasGames) {
                    Column { state.mine?.rows?.forEachIndexed { index, row -> GameRow(row, isFirst = index == 0) { model.openGame(row.gameRef) } } }
                }
            }
            LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(vertical = RcSpacing.s16)) { standings(results, state, model) }
        }
        return@BoxWithConstraints
    }
    LazyColumn(
        Modifier.widthIn(max = 640.dp).fillMaxSize(),
        contentPadding = PaddingValues(RcSpacing.screenMargin),
    ) {
        item("header") {
            Column(Modifier.padding(bottom = RcSpacing.s12), Arrangement.spacedBy(RcSpacing.s12)) {
                Header(results)
                Podium(results.podium)
                OwnResult(state.mine, pool, model)
                if (state.hasGames) {
                    RcSegmented(ResultsPart.entries.map { RcOption(it, it.title) }, state.part, model::choose, "What to show")
                }
            }
        }
        if (state.hasGames && state.part == ResultsPart.Games) {
            val rows = state.mine?.rows.orEmpty()
            items(rows, key = { "game-${it.gameRef}" }) { row -> GameRow(row, isFirst = row === rows.first()) { model.openGame(row.gameRef) } }
        } else {
            standings(results, state, model)
        }
    }
}

private fun LazyListScope.standings(results: TournamentResults, state: TournamentResultsState, model: TournamentResultsModel) {
    item("standings-head") {
        Column(Modifier.boxed(isFirst = true)) {
            Box(Modifier.heightIn(min = RcSize.button).padding(horizontal = RcSpacing.cardPaddingCompact), Alignment.CenterStart) {
                RcOverline(ArenaCopy.standingsHeading(results.tournament.players, isFinal = true))
            }
            StandingsHead(Modifier.rcEdges(RcTheme.colors.border, top = true))
        }
    }
    if (results.standings.isEmpty()) {
        item("standings-none") {
            Box(Modifier.fillMaxWidth().boxed().padding(RcSpacing.cardPadding)) {
                RcText("Nobody played a game in this arena.", RcTextRole.ButtonSecondary, color = RcTheme.colors.textSoft)
            }
        }
    }
    items(results.standings, key = { "standing-${it.key}" }) { row ->
        Box(Modifier.boxed()) {
            StandingRowView(row, isMe = row.player.ref != null && row.player.ref == state.myRef, model::openPlayer)
        }
    }
    item("standings-note") {
        Box(Modifier.fillMaxWidth().boxed(isLast = true).padding(RcSpacing.cardPaddingCompact)) {
            RcText(ArenaCopy.TIE_BREAK, RcTextRole.Caption, color = RcTheme.colors.textSoft)
        }
    }
}

@Composable
private fun Header(results: TournamentResults) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
    val tournament = results.tournament
    val day = tournament.finishedAt.isoMillis()?.let { ArenaCopy.day(it) }
    RcOverline(listOfNotNull("Finished", day, tournament.clock.label).joinToString(" · "), heading = false)
    RcText(tournament.name, RcTextRole.Result, Modifier.semantics { heading() }, color = RcTheme.colors.text)
}

/** Second, first, third, on steps of three heights. */
@Composable
private fun Podium(podium: List<StandingRow>) {
    if (podium.isEmpty()) return
    RcCard {
        if (isLargeText()) {
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                for (row in podium.take(3)) {
                    RcText(
                        "${ArenaCopy.ordinal(row.rank)} · ${row.player.displayName} · ${row.score} pts",
                        RcTextRole.ButtonSecondary,
                        color = RcTheme.colors.text,
                    )
                }
            }
        } else {
            Row(Modifier.semantics { isTraversalGroup = true }, Arrangement.spacedBy(RcSpacing.s8), Alignment.Bottom) {
                for (row in TournamentResultsState.steps(podium)) PodiumPlace(row, Modifier.weight(1f))
            }
        }
    }
}

private val STEP = 24.dp

@Composable
private fun PodiumPlace(row: StandingRow, modifier: Modifier) {
    val colors = RcTheme.colors
    val isFirst = row.rank == 1
    Column(
        modifier.clearAndSetSemantics {
            contentDescription = "${ArenaCopy.ordinal(row.rank)}, ${row.player.displayName}, ${ArenaCopy.points(row.score)}"
            traversalIndex = row.rank.toFloat()
        },
        Arrangement.spacedBy(RcSpacing.s4),
        Alignment.CenterHorizontally,
    ) {
        if (isFirst) RcIconImage(RcIcon.Leader, size = RcSize.iconControl, tint = colors.warn)
        PersonAvatar(row.player, size = RcSize.avatarM)
        RcText(
            row.player.displayName,
            if (isFirst) RcTextRole.Button else RcTextRole.ButtonSecondary,
            color = colors.text,
            textAlign = TextAlign.Center,
            maxLines = 1,
        )
        RcOverline("${row.score} pts", heading = false)
        Box(
            Modifier
                .fillMaxWidth()
                .height(STEP * maxOf(4 - row.rank, 1))
                .background(colors.fill)
                .border(RcStroke.hairline, colors.border),
            Alignment.Center,
        ) { RcText("${row.rank}", RcTextRole.Button, color = colors.text) }
    }
}

@Composable
private fun OwnResult(mine: MyResults?, pool: TimeClass, model: TournamentResultsModel) {
    val colors = RcTheme.colors
    if (mine == null) {
        RcButton("Next Tournament", model::openNext, Modifier.fillMaxWidth(), RcButtonVariant.Secondary)
        return
    }
    RcCard(gap = RcSpacing.s12) {
        RcOverline("Your Result")
        if (mine.played) {
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
                RcText(ResultsCopy.headline(mine), RcTextRole.SectionSerif, color = colors.text)
                RcText(ResultsCopy.stats(mine, pool), RcTextRole.Rating, color = colors.textSoft)
                val story = ResultsCopy.story(mine)
                if (story.isNotEmpty()) RcText(story, RcTextRole.ButtonSecondary, color = colors.textSoft)
            }
            RcButtonRow(Modifier.fillMaxWidth()) {
                RcButton("Review My Games", model::reviewGames, Modifier.testTag("results-review"))
                RcButton("Next Tournament", model::openNext, variant = RcButtonVariant.Secondary)
            }
        } else {
            RcText(
                "You joined but didn’t play a game, so there is nothing to review.",
                RcTextRole.ButtonSecondary,
                color = colors.textSoft,
            )
            RcButton("Find the Next Tournament", model::openNext, Modifier.fillMaxWidth())
        }
    }
}

@Composable
private fun GameRow(row: MyResultRow, isFirst: Boolean, onOpen: () -> Unit) {
    val colors = RcTheme.colors
    val (word, tone) = when (row.result) {
        GameResult.Win -> "Win" to RcTone.Good
        GameResult.Loss -> "Loss" to RcTone.Bad
        GameResult.Draw -> "Draw" to RcTone.Neutral
        GameResult.Unknown -> "Aborted" to RcTone.Neutral
    }
    val note = row.note?.takeIf(String::isNotEmpty)
    Row(
        Modifier
            .fillMaxWidth()
            .boxed(isFirst, isLast = true)
            .heightIn(min = RcSize.rowSwitch)
            .clickable(onClick = onOpen)
            .clearAndSetSemantics {
                contentDescription = listOfNotNull("$word against ${row.opponent.displayName}, ${ArenaCopy.points(row.points)}", note)
                    .joinToString(". ")
                role = Role.Button
                onClick("open the review") {
                    onOpen()
                    true
                }
            }
            .padding(horizontal = RcSpacing.cardPaddingCompact, vertical = RcSpacing.s8),
        Arrangement.spacedBy(RcSpacing.s12),
        Alignment.CenterVertically,
    ) {
        Box(Modifier.widthIn(min = 52.dp)) { RcTag(word, tone = tone) }
        Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s2)) {
            RcText("vs ${row.opponent.displayName}", RcTextRole.Button, color = colors.text)
            if (note != null) RcText(note, RcTextRole.Ui, color = colors.textSoft, maxLines = if (isLargeText()) Int.MAX_VALUE else 2)
        }
        if (row.fire) RcTag("2×", tone = RcTone.Warn)
        RcText(ResultsCopy.points(row.points), RcTextRole.Move, color = colors.text)
        RcIconImage(RcIcon.Forward, tint = colors.textSoft)
    }
}

@Composable
private fun ResultsSkeleton() = Box(Modifier.fillMaxSize().background(RcTheme.colors.bg), Alignment.TopCenter) {
    RcSkeletonRegion(Modifier.widthIn(max = 640.dp).fillMaxWidth()) {
        Column(Modifier.padding(RcSpacing.screenMargin), Arrangement.spacedBy(RcSpacing.s12)) {
            RcSkeleton(Modifier.size(160.dp, RcSpacing.s12))
            RcSkeleton(Modifier.size(240.dp, RcSpacing.s32))
            RcSkeleton(Modifier.fillMaxWidth().height(180.dp))
            RcSkeleton(Modifier.fillMaxWidth().height(140.dp))
            repeat(4) { RcSkeletonRow() }
        }
    }
}
