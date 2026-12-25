package tech.playchess.replaychess.feature.learn.legends

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.data.model.LegendDetail
import tech.playchess.replaychess.core.data.model.LegendLesson
import tech.playchess.replaychess.core.data.model.LegendPosition
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.LearnSection
import tech.playchess.replaychess.core.data.route.LegendEntry
import tech.playchess.replaychess.core.data.route.LessonSource
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcCardHeader
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonText
import tech.playchess.replaychess.core.designsystem.component.RcStars
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.learn.support.Centred
import tech.playchess.replaychess.feature.learn.support.FlowTags
import tech.playchess.replaychess.feature.learn.support.LearnColumn
import tech.playchess.replaychess.feature.learn.support.LearnPage
import tech.playchess.replaychess.feature.learn.support.LearnText
import tech.playchess.replaychess.feature.learn.support.LegendPortrait
import tech.playchess.replaychess.feature.learn.support.LoadFailure
import tech.playchess.replaychess.feature.learn.support.OfflineNote
import tech.playchess.replaychess.feature.learn.support.SearchButton
import tech.playchess.replaychess.feature.learn.support.curly
import tech.playchess.replaychess.feature.learn.support.hasLargeText
import tech.playchess.replaychess.feature.learn.support.learnRow
import tech.playchess.replaychess.feature.learn.support.openForMember
import tech.playchess.replaychess.feature.learn.support.readAsOne

/** What can be done on the page of a legend. */
internal class LegendActions(
    val refresh: () -> Unit = {},
    val play: (position: String) -> Unit = {},
    val openLesson: (String) -> Unit = {},
    val openPosition: (String) -> Unit = {},
    val openLegends: () -> Unit = {},
)

@Composable
internal fun LegendScreen(slug: String) {
    val model = hiltViewModel<LegendViewModel, LegendViewModel.Factory> { it.create(slug) }
    val state by model.state.collectAsStateWithLifecycle()
    val navigator = LocalNavigator.current
    RcTopBarContent(actions = { SearchButton { navigator.push(AppRoute.Search()) } })
    // Back from a lesson: its result is in the count.
    LaunchedEffect(model) { model.loadProgress() }
    fun clicked(target: String) = model.analytics.track("legend_cta_clicked", mapOf("legend" to slug, "target" to target))
    LegendPage(
        state,
        LegendActions(
            refresh = model::refresh,
            play = { position ->
                clicked("play")
                navigator.openForMember(AppRoute.LegendGame(position, LegendEntry.Legend), state.viewer, model.analytics, "legend")
            },
            openLesson = { lesson ->
                clicked("lesson")
                navigator.openForMember(AppRoute.Lesson(lesson, LessonSource.Legend), state.viewer, model.analytics, "lesson")
            },
            openPosition = { navigator.push(AppRoute.LegendPosition(it)) },
            openLegends = { navigator.push(AppRoute.Learn(LearnSection.Legends())) },
        ),
    )
}

/** LN2: one legend. */
@Composable
internal fun LegendPage(state: LegendState, actions: LegendActions) {
    val page = state.page
    LearnPage(isRefreshing = page.isRefreshing, onRefresh = actions.refresh) { window ->
        LearnColumn {
            if (page.isOffline) OfflineNote(actions.refresh)
            val legend = page.value
            when {
                legend != null && window.isWide(760.dp) -> Centred(1_080.dp) {
                    Row(Modifier.padding(RcSpacing.screenMargin), Arrangement.spacedBy(RcSpacing.s32)) {
                        Hero(state, legend, actions, Modifier.width(minOf(380.dp, window.width * 0.4f)))
                        Cards(state, legend, actions, Modifier.weight(1f))
                    }
                }
                legend != null -> Column(Modifier.padding(RcSpacing.screenMargin), Arrangement.spacedBy(RcSpacing.s24)) {
                    Hero(state, legend, actions)
                    Cards(state, legend, actions)
                }
                page.isMissing -> RcEmptyState(
                    "Legend not found",
                    "This link may be old, or the legend is not in the catalogue. The other legends are still there.",
                    art = RcArt.Error404,
                    action = RcAction("Back to Legends", onClick = actions.openLegends),
                )
                page.error != null -> LoadFailure(
                    page.error,
                    "Failed to fetch the legend",
                    "The catalogue server didn’t answer. Your connection looks fine.",
                    actions.refresh,
                    page.isRefreshing,
                )
                else -> LegendSkeleton()
            }
        }
    }
}

@Composable
private fun Hero(state: LegendState, legend: LegendDetail, actions: LegendActions, modifier: Modifier = Modifier) {
    val card = legend.card
    Column(modifier, verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
        LegendHead(legend)
        legend.bio?.trim()?.takeIf(String::isNotEmpty)?.let { RcText(it.curly(), RcTextRole.Body, Modifier.widthIn(max = 640.dp)) }
        Column(Modifier.widthIn(max = RcSize.readableMaxWidth), Arrangement.spacedBy(RcSpacing.s8)) {
            state.playSlug?.let { position ->
                RcButton(
                    state.playLabel,
                    { actions.play(position) },
                    Modifier.fillMaxWidth().testTag("legend-play"),
                    size = RcButtonSize.Large,
                    icon = RcIcon.TabPlay,
                )
            }
            state.nextLesson?.let { lesson ->
                RcButton(
                    state.lessonsLabel,
                    { actions.openLesson(lesson) },
                    Modifier.fillMaxWidth().testTag("legend-lessons"),
                    variant = RcButtonVariant.Secondary,
                    size = RcButtonSize.Large,
                    icon = RcIcon.LessonStep,
                )
            }
        }
        FlowTags {
            RcTag(LearnText.count(card.positionsCount, "position"))
            if (state.lessons.isNotEmpty()) RcTag(LearnText.count(state.lessons.size, "lesson"))
            if (legend.themes.isNotEmpty()) RcTag("Themes: " + legend.themes.joinToString(" · ", transform = LearnText::theme))
        }
    }
}

/** The picture, the name and the facts of a legend. */
@Composable
internal fun LegendHead(legend: LegendDetail) {
    val card = legend.card
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
        val name: @Composable (Modifier) -> Unit = { RcText(card.name, RcTextRole.Title, it.semantics { heading() }) }
        if (hasLargeText()) {
            LegendPortrait(card.name, card.portrait?.url256, size = RcSize.avatarXL)
            name(Modifier)
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16), verticalAlignment = Alignment.CenterVertically) {
                LegendPortrait(card.name, card.portrait?.url256, size = RcSize.avatarXL)
                name(Modifier.weight(1f))
            }
        }
        val soft = RcTheme.colors.textSoft
        RcText(LearnText.breaking(LearnText.legendFacts(legend)), RcTextRole.Rating, color = soft)
        // The licence asks for it wherever the portrait is shown large.
        card.portrait?.credit?.trim()?.takeIf(String::isNotEmpty)?.let { RcText("Portrait: $it", RcTextRole.Caption, color = soft) }
    }
}

@Composable
private fun Cards(state: LegendState, legend: LegendDetail, actions: LegendActions, modifier: Modifier = Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(RcSpacing.cardGap)) {
        if (state.lessons.isNotEmpty()) {
            RcCard(padding = 0.dp) {
                RcCardHeader("Famous games")
                state.lessons.forEachIndexed { index, lesson ->
                    if (index > 0) RcDivider()
                    LessonRow(lesson, state.stars(lesson.slug)) { actions.openLesson(lesson.slug) }
                }
            }
        }
        if (legend.positions.isNotEmpty()) {
            RcCard(padding = 0.dp) {
                RcCardHeader("Positions to play")
                legend.positions.forEachIndexed { index, row ->
                    if (index > 0) RcDivider()
                    PlayablePosition(
                        row,
                        onOpen = { actions.openPosition(row.position.slug) },
                        onPlay = { actions.play(row.position.slug) }.takeIf { state.viewer.showsPractice },
                    )
                }
            }
        }
        if (state.lessons.isEmpty() && legend.positions.isEmpty()) {
            RcEmptyCard(
                "Nothing to Play Yet",
                "Positions from ${LearnText.possessive(LegendState.short(legend))} games are being prepared. Other legends have some ready.",
                action = RcAction("Browse Legends", onClick = actions.openLegends),
            )
        }
    }
}

/** A narrated game of a legend, with the best result of a member. */
@Composable
internal fun LessonRow(lesson: LegendLesson, stars: Int?, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val soft = RcTheme.colors.textSoft
    Row(
        modifier
            .fillMaxWidth()
            .testTag("lesson-${lesson.slug}")
            .learnRow(onClick = onClick)
            .heightIn(min = 76.dp)
            .padding(horizontal = RcSpacing.cardPadding, vertical = RcSpacing.sheetGap),
        Arrangement.spacedBy(RcSpacing.s12),
        Alignment.CenterVertically,
    ) {
        RcMiniBoard(lesson.fen, "", orientation = lesson.orient)
        Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(lesson.title, RcTextRole.Button)
            if (lesson.sub.isNotBlank()) RcText(lesson.sub, RcTextRole.Ui, color = soft)
            if (stars != null) RcStars(stars, Modifier.padding(top = RcSpacing.s2), size = 12.dp)
        }
        RcIconImage(RcIcon.Forward, tint = soft)
    }
}

/** A position that opens its page, with its own Play button. */
@Composable
internal fun PlayablePosition(row: LegendPosition, onOpen: () -> Unit, onPlay: (() -> Unit)?) {
    val position = row.position
    val open: @Composable (Modifier) -> Unit = { modifier ->
        Row(
            modifier
                .testTag("position-${position.slug}")
                .learnRow(label = "Open the position", onClick = onOpen)
                .heightIn(min = 76.dp)
                .padding(start = RcSpacing.cardPadding, end = RcSpacing.s12)
                .padding(vertical = RcSpacing.sheetGap),
            Arrangement.spacedBy(RcSpacing.s12),
            Alignment.CenterVertically,
        ) {
            RcMiniBoard(position.fen, "", orientation = position.heroSide)
            Column(Modifier.weight(1f).readAsOne(), Arrangement.spacedBy(RcSpacing.s2)) {
                RcText(row.title, RcTextRole.Button)
                RcText(LegendState.positionLine(position), RcTextRole.Ui, color = RcTheme.colors.textSoft)
            }
        }
    }
    val play: @Composable (Modifier) -> Unit = { modifier ->
        onPlay?.let {
            RcButton("Play", it, modifier.heightIn(min = RcSize.touchTarget), RcButtonVariant.Secondary, description = "Play ${row.title}")
        }
    }
    if (hasLargeText()) {
        Column {
            open(Modifier.fillMaxWidth())
            play(Modifier.fillMaxWidth().padding(horizontal = RcSpacing.cardPadding).padding(bottom = RcSpacing.s12))
        }
    } else {
        Row(verticalAlignment = Alignment.CenterVertically) {
            open(Modifier.weight(1f))
            play(Modifier.padding(end = RcSpacing.cardPadding))
        }
    }
}

@Composable
private fun LegendSkeleton() = RcSkeletonRegion(Modifier.padding(RcSpacing.screenMargin)) {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s16), verticalAlignment = Alignment.CenterVertically) {
            RcSkeleton(Modifier.size(RcSize.avatarXL), circle = true)
            RcSkeleton(Modifier.width(180.dp).height(34.dp))
        }
        RcSkeleton(Modifier.width(240.dp).height(12.dp))
        RcSkeletonText()
        RcSkeleton(Modifier.fillMaxWidth().height(RcSize.buttonLarge))
        RcSkeleton(Modifier.fillMaxWidth().height(220.dp))
    }
}
