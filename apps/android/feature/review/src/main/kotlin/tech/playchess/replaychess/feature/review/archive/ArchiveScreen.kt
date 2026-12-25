package tech.playchess.replaychess.feature.review.archive

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.model.GameRow
import tech.playchess.replaychess.core.data.model.ImportRun
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.AppTab
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcPageHeader
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcRemovableChip
import tech.playchess.replaychess.core.designsystem.component.RcRouteProgress
import tech.playchess.replaychess.core.designsystem.component.RcSearchField
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcTabs
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.review.shared.MembersOnly

/** RV1, My Games: the first screen of the Review tab. */
@Composable
internal fun ArchiveScreen(route: AppRoute.Games) {
    val model = hiltViewModel<ArchiveModel, ArchiveModel.Factory> { it.create(route.filter) }
    LifecycleResumeEffect(model) {
        model.shown()
        onPauseOrDispose { }
    }
    Archive(model)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Archive(model: ArchiveModel) {
    val navigator = LocalNavigator.current
    val colors = RcTheme.colors
    var isFiltering by rememberSaveable { mutableStateOf(false) }
    val pull = rememberPullToRefreshState()
    val list = rememberLazyListState()
    PullToRefreshBox(
        isRefreshing = model.isRefreshing,
        onRefresh = model::pulled,
        state = pull,
        indicator = {
            PullToRefreshDefaults.Indicator(
                pull,
                model.isRefreshing,
                Modifier.align(Alignment.TopCenter),
                containerColor = colors.surface,
                color = colors.accent,
            )
        },
    ) {
        BoxWithConstraints(Modifier.fillMaxSize()) {
            // On a tablet the list stays as wide as a hand can follow.
            val side = maxOf(RcSpacing.screenMargin, (maxWidth - ListMaxWidth) / 2 + RcSpacing.screenMargin)
            LazyColumn(
                Modifier.fillMaxSize().testTag("games"),
                state = list,
                contentPadding = PaddingValues(start = side, end = side, bottom = RcSpacing.s24),
            ) {
                item(key = "header") { RcPageHeader("My games", overline = "Review", padding = PaddingValues(top = RcSpacing.s16, bottom = RcSpacing.s16)) }
                val phase = model.phase
                if (phase is ArchiveModel.Phase.Locked) {
                    item(key = "locked") { MembersOnly(phase.reason) }
                    return@LazyColumn
                }
                item(key = "search") { SearchLine(model.search, model.filter.chips.size) { isFiltering = true } }
                if (phase == ArchiveModel.Phase.Loading) {
                    item(key = "skeleton") { ArchiveSkeleton(Modifier.padding(top = RcSpacing.s12)) }
                    return@LazyColumn
                }
                if (model.filter.chips.isNotEmpty()) {
                    item(key = "chips") { Chips(model.filter.chips, model::remove, model::clearFilters, Modifier.padding(top = RcSpacing.s12)) }
                }
                if (phase is ArchiveModel.Phase.Failed) {
                    item(key = "failed") { LoadError(phase.error, model::retry, Modifier.padding(top = RcSpacing.s12)) }
                    return@LazyColumn
                }
                model.tabs?.let { tabs ->
                    item(key = "tabs") {
                        RcTabs(
                            tabs.map { RcOption(it, "${ArchiveText.source(it)} ${model.count(it)}") },
                            model.filter.source,
                            model::select,
                            Modifier.padding(top = RcSpacing.s12),
                        )
                    }
                }
                model.importing?.let { run -> item(key = "import") { ImportCard(run, Modifier.padding(top = RcSpacing.s12)) } }
                if (model.isStale) {
                    item(key = "stale") {
                        RcBanner(
                            "Couldn’t refresh. These are the games of your last visit.",
                            Modifier.padding(top = RcSpacing.s12),
                            tone = RcBannerTone.Warn,
                            actionLabel = "Try Again",
                            onAction = model::tryAgain,
                        )
                    }
                }
                item(key = "gap") { Box(Modifier.padding(top = RcSpacing.s12)) }
                if (model.rows.isEmpty()) {
                    item(key = "empty") {
                        Empty(ArchiveText.empty(model.filter, model.isSourceLinked, model.canImport), Modifier.changing(model.isChanging)) { way ->
                            when (way) {
                                ArchiveText.Way.Play -> navigator.switchTab(AppTab.Play)
                                ArchiveText.Way.Import, ArchiveText.Way.Link -> navigator.push(AppRoute.SettingsDetail(SettingsSection.Connected))
                                ArchiveText.Way.ClearSearch -> model.clearSearch()
                                ArchiveText.Way.ClearFilters -> model.clearFilters()
                            }
                        }
                    }
                } else {
                    val last = model.rows.lastIndex
                    itemsIndexed(model.rows, key = { _, row -> row.ref }, contentType = { _, _ -> "game" }) { index, row ->
                        LaunchedEffect(index, last) { model.reached(index) }
                        GameLine(
                            row,
                            isFirst = index == 0,
                            isLast = index == last,
                            Modifier.changing(model.isChanging),
                        ) { navigator.push(AppRoute.Review(row.ref, source = SOURCE)) }
                    }
                    item(key = "more") { More(model.more, model::loadMore) }
                }
            }
            if (model.isChanging) RcRouteProgress(Modifier.align(Alignment.TopCenter))
        }
    }
    if (isFiltering) {
        FilterSheet(
            model.filter,
            total = model::total,
            onApply = {
                isFiltering = false
                model.apply(it)
            },
            onDismiss = { isFiltering = false },
        )
    }
    // Another filter starts at its top.
    LaunchedEffect(model.filter) { if (list.firstVisibleItemIndex > 0) list.scrollToItem(0) }
}

/** The rows of the filter before, while the next ones are on their way. */
@Composable
private fun Modifier.changing(isChanging: Boolean): Modifier {
    val alpha by animateFloatAsState(if (isChanging) 0.6f else 1f, RcMotion.fade.spec(RcTheme.reduceMotion), label = "changing")
    return this.alpha(alpha)
}

/** From this font scale on a row has not enough width for its four parts beside each other. */
@Composable
internal fun isLargeText(): Boolean = LocalDensity.current.fontScale >= 1.4f

@Composable
private fun SearchLine(search: TextFieldState, filters: Int, onFilter: () -> Unit) {
    val keyboard = LocalSoftwareKeyboardController.current
    val field = @Composable { modifier: Modifier ->
        RcSearchField(search, "Opponent or opening", modifier.testTag("games-search"), onSearch = { keyboard?.hide() })
    }
    val button = @Composable {
        RcButton(
            if (filters == 0) "Filter" else "Filter · $filters",
            onFilter,
            variant = RcButtonVariant.Secondary,
            icon = RcIcon.Filter,
            description = if (filters == 0) "Filter" else "Filter, $filters active",
        )
    }
    if (isLargeText()) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            field(Modifier.fillMaxWidth())
            button()
        }
    } else {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
            field(Modifier.weight(1f))
            button()
        }
    }
}

@Composable
private fun Chips(chips: List<FilterChip>, onRemove: (FilterChip) -> Unit, onClear: () -> Unit, modifier: Modifier = Modifier) = FlowRow(
    modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    itemVerticalAlignment = Alignment.CenterVertically,
) {
    chips.forEach { chip -> RcRemovableChip(chip.label, { onRemove(chip) }) }
    RcButton("Clear All", onClear, variant = RcButtonVariant.Text)
}

/** One game: result, opponent and note, date, change of the rating. */
@Composable
private fun GameLine(row: GameRow, isFirst: Boolean, isLast: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val colors = RcTheme.colors
    val box = modifier
        .fillMaxWidth()
        .background(colors.surface)
        .rcEdges(colors.border, top = isFirst, bottom = isLast, left = true, right = true)
        .then(if (isLast) Modifier else Modifier.rcEdges(colors.borderSubtle, bottom = true))
        .clickable(role = Role.Button, onClick = onClick)
        .testTag("game-row")
        .clearAndSetSemantics { contentDescription = ArchiveText.spoken(row) }
    if (isLargeText()) {
        Column(box.padding(RcSpacing.s12), verticalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            Result(row)
            Who(row, isLarge = true, Modifier.fillMaxWidth())
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                PlayedAt(row)
                Delta(row)
            }
        }
    } else {
        Row(
            box.heightIn(min = RowHeight).padding(horizontal = RcSpacing.s12, vertical = RcSpacing.s8),
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.widthIn(min = TagWidth)) { Result(row) }
            Who(row, isLarge = false, Modifier.weight(1f))
            PlayedAt(row)
            Box(Modifier.widthIn(min = DeltaWidth), contentAlignment = Alignment.CenterEnd) { Delta(row) }
        }
    }
}

@Composable
private fun Result(row: GameRow) {
    val (label, tone) = ArchiveText.result(row.result)
    RcTag(label, tone = tone)
}

@Composable
private fun Who(row: GameRow, isLarge: Boolean, modifier: Modifier) {
    val colors = RcTheme.colors
    val lines = if (isLarge) Int.MAX_VALUE else 1
    val note = ArchiveText.note(row)
    Column(modifier, verticalArrangement = Arrangement.spacedBy(RcSpacing.s2)) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6)) {
            RcText(row.opponent.name, RcTextRole.Body, Modifier.weight(1f, fill = false).alignByBaseline(), color = colors.text, maxLines = lines)
            ArchiveText.rating(row.opponent)?.let {
                RcText(it, RcTextRole.Rating, Modifier.alignByBaseline(), color = colors.textSoft, maxLines = 1, softWrap = false)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6), verticalAlignment = Alignment.CenterVertically) {
            if (note.isBusy) RcSpinner(size = RcSize.iconTag, color = colors.textSoft)
            RcText(note.text, RcTextRole.Ui, color = colors.textSoft, maxLines = lines)
        }
    }
}

@Composable
private fun PlayedAt(row: GameRow) = RcText(row.playedAtLabel, RcTextRole.Ui, color = RcTheme.colors.textSoft, maxLines = 1, softWrap = false)

@Composable
private fun Delta(row: GameRow) {
    val value = row.ratingDelta ?: 0
    val color = if (value > 0) RcTheme.colors.good else if (value < 0) RcTheme.colors.bad else RcTheme.colors.textSoft
    RcText(ArchiveText.delta(row.ratingDelta), RcTextRole.Rating, color = color, maxLines = 1, softWrap = false)
}

@Composable
private fun More(more: ArchiveModel.More, onRetry: () -> Unit) {
    val colors = RcTheme.colors
    when (more) {
        ArchiveModel.More.None -> Unit
        ArchiveModel.More.Idle, ArchiveModel.More.Loading -> Row(
            Modifier.fillMaxWidth().heightIn(min = RcSize.touchTarget),
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RcSpinner(color = colors.textSoft)
            RcText("Loading more games…", RcTextRole.Ui, color = colors.textSoft)
        }
        ArchiveModel.More.Failed -> Column(
            Modifier.fillMaxWidth().padding(top = RcSpacing.s12),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            RcText("Couldn’t load more", RcTextRole.Ui, color = colors.textSoft)
            RcButton("Try Again", onRetry, variant = RcButtonVariant.Text)
        }
    }
}

@Composable
private fun Empty(empty: ArchiveText.Empty, modifier: Modifier = Modifier, onWay: (ArchiveText.Way) -> Unit) {
    val colors = RcTheme.colors
    val box = modifier.fillMaxWidth().background(colors.surface).border(RcStroke.hairline, colors.border)
    if (empty.title != null) {
        RcEmptyState(
            empty.title,
            empty.body,
            box,
            art = RcArt.EmptyGames,
            action = empty.way?.let { way -> RcAction(way.label, if (way == ArchiveText.Way.Play) RcIcon.TabPlay else null) { onWay(way) } },
            link = empty.other?.let { way -> RcAction(way.label) { onWay(way) } },
        )
        return
    }
    Column(
        box.padding(horizontal = RcSpacing.s16, vertical = RcSpacing.s24),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s16),
    ) {
        RcText(empty.body, RcTextRole.Body, Modifier.widthIn(max = RcSize.readableMaxWidth), color = colors.textSoft, textAlign = TextAlign.Center)
        empty.way?.let { way -> RcButton(way.label, { onWay(way) }, icon = if (way == ArchiveText.Way.Play) RcIcon.TabPlay else null) }
    }
}

@Composable
private fun LoadError(error: ApiError, onRetry: () -> Unit, modifier: Modifier = Modifier) = RcErrorState(
    "Couldn’t load your games",
    if (error.isConnectionProblem) "Check your connection and try again." else "Something went wrong on our side.",
    modifier.background(RcTheme.colors.surface).border(RcStroke.hairline, RcTheme.colors.border),
    art = if (error.isConnectionProblem) RcArt.Offline else RcArt.Error500,
    icon = if (error.isConnectionProblem) RcIcon.Offline else RcIcon.StatusWarn,
    action = RcAction("Try Again", onClick = onRetry),
)

@Composable
private fun ImportCard(run: ImportRun, modifier: Modifier = Modifier) {
    val colors = RcTheme.colors
    Column(
        modifier
            .fillMaxWidth()
            .background(colors.surface)
            .border(RcStroke.hairline, colors.border)
            .padding(RcSpacing.s12)
            .semantics(mergeDescendants = true) { },
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
            RcSpinner(color = colors.textSoft)
            RcOverline(ArchiveText.importing(run), Modifier.weight(1f), heading = false)
        }
        val total = run.total ?: 0
        RcProgressBar(if (total > 0) run.imported.toFloat() / total else 0f, "Import")
    }
}

@Composable
private fun ArchiveSkeleton(modifier: Modifier = Modifier) = RcSkeletonRegion(
    modifier.fillMaxWidth().background(RcTheme.colors.surface).border(RcStroke.hairline, RcTheme.colors.border),
    label = "Loading your games…",
) {
    val line = RcTheme.colors.borderSubtle
    Column {
        repeat(SKELETON_ROWS) { index ->
            Row(
                Modifier.fillMaxWidth().heightIn(min = RowHeight).rcEdges(line, bottom = index < SKELETON_ROWS - 1).padding(horizontal = RcSpacing.s12),
                horizontalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RcSkeleton(Modifier.size(TagWidth, 20.dp))
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                    RcSkeleton(Modifier.size(if (index % 2 == 0) 132.dp else 108.dp, 12.dp))
                    RcSkeleton(Modifier.size(if (index % 3 == 0) 172.dp else 148.dp, 10.dp))
                }
                RcSkeleton(Modifier.size(44.dp, 10.dp))
            }
        }
    }
}

/** Where a review was opened from, for the name of its back button. */
internal const val SOURCE = "archive"

private const val SKELETON_ROWS = 9
private val ListMaxWidth = 760.dp
private val RowHeight = 60.dp
private val TagWidth = 48.dp
private val DeltaWidth = 30.dp
