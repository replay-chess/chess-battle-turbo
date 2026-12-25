package tech.playchess.replaychess.feature.train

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
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.data.model.BankFacets
import tech.playchess.replaychess.core.data.model.BankPage
import tech.playchess.replaychess.core.data.model.BankRow
import tech.playchess.replaychess.core.data.model.BankState
import tech.playchess.replaychess.core.data.model.Facet
import tech.playchess.replaychess.core.data.model.SquarePair
import tech.playchess.replaychess.core.data.nav.LocalNavigator
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.BankFilter
import tech.playchess.replaychess.core.data.route.BankSource
import tech.playchess.replaychess.core.data.route.BankView
import tech.playchess.replaychess.core.data.route.GamePhase
import tech.playchess.replaychess.core.data.route.SessionSource
import tech.playchess.replaychess.core.data.route.SessionStart
import tech.playchess.replaychess.core.data.route.SettingsSection
import tech.playchess.replaychess.core.data.service.FollowLoad
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.data.service.LocalAppServices
import tech.playchess.replaychess.core.data.service.me
import tech.playchess.replaychess.core.data.service.paywallReason
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcArtImage
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonSize
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcChip
import tech.playchess.replaychess.core.designsystem.component.RcCountBadge
import tech.playchess.replaychess.core.designsystem.component.RcEmptyCard
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcGradeBadge
import tech.playchess.replaychess.core.designsystem.component.RcHubRow
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcOfflineChip
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcPullToRefresh
import tech.playchess.replaychess.core.designsystem.component.RcRemovableChip
import tech.playchess.replaychess.core.designsystem.component.RcRouteProgress
import tech.playchess.replaychess.core.designsystem.component.RcSegmented
import tech.playchess.replaychess.core.designsystem.component.RcSettingsRow
import tech.playchess.replaychess.core.designsystem.component.RcSheet
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSpinner
import tech.playchess.replaychess.core.designsystem.component.RcTag
import tech.playchess.replaychess.core.designsystem.component.RcTagStyle
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTone
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcToast
import tech.playchess.replaychess.core.designsystem.shell.RcToastKind
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** What the rows and the detail can do. */
private class BankActions(
    val solve: (BankRow) -> Unit,
    val seeInGame: (BankRow) -> Unit,
    /** Null: rows have no menu. */
    val menu: ((BankRow) -> Unit)?,
    /** The row whose session is being made. */
    val solving: String?,
)

/** Every position from the member's own games that they got wrong (07 section 5). */
@Composable
internal fun BankScreen(
    route: AppRoute.MistakeBank,
    model: BankViewModel = hiltViewModel<BankViewModel, BankViewModel.Factory> { it.create(route) },
) {
    val ui by model.ui.collectAsStateWithLifecycle()
    val starter by model.starter.state.collectAsStateWithLifecycle()
    val services = LocalAppServices.current
    val online by services.system.online.collectAsStateWithLifecycle()
    val me = services.session.state.collectAsStateWithLifecycle().value.me
    val overlays = LocalRcOverlays.current
    val navigator = LocalNavigator.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    var showsFilter by rememberSaveable { mutableStateOf(false) }
    var menuRow by remember { mutableStateOf<BankRow?>(null) }
    var solving by remember { mutableStateOf<String?>(null) }

    RcTopBarContent("Mistake Bank")
    FollowLoad(model.whole)
    LaunchedEffect(model, lifecycle) { lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { model.watchTheClock() } }
    LaunchedEffect(model) {
        model.news.collect { news ->
            overlays.toast(
                when (news) {
                    is BankNews.Removed ->
                        RcToast("Removed from your Mistake Bank", RcToastKind.Undo, "Undo") { model.undo(news.row) }
                    BankNews.NotRemoved -> RcToast("Couldn’t remove that position.", RcToastKind.Error)
                    is BankNews.Failed -> RcToast(news.text, RcToastKind.Error)
                },
            )
        }
    }
    // The toast's button has nothing to undo once the server knows.
    LifecycleStartEffect(model) { onStopOrDispose { if (model.confirmAll()) overlays.clear() } }

    val isOffline = ui.whole.isOffline || !online
    val open: (String) -> Unit = { navigator.push(AppRoute.TrainSession(SessionStart.Resume(it))) }
    val actions = BankActions(
        solve = { row ->
            if (isOffline) {
                overlays.toast(RcToast("Needs a connection", RcToastKind.Warning))
            } else if (solving == null) {
                solving = row.cardRef
                scope.launch {
                    model.solve(row)?.let(open)
                    solving = null
                }
            }
        },
        seeInGame = { row ->
            model.seesInGame()
            navigator.push(AppRoute.Review(row.gameRef, row.gamePly, source = "bank"))
        },
        menu = if (me?.flag("bank-remove") == true) ({ menuRow = it }) else null,
        solving = solving,
    )
    val page = ui.page
    val reason = ui.whole.error?.paywallReason
    val failure = LoadFailure.of(ui.whole, "your Mistake Bank")
    Column(Modifier.fillMaxSize()) {
        when {
            reason != null -> GatePage(TrainPlace.Bank, reason)
            page != null && page.state == BankState.Empty -> BankEmptyPage(page)
            page != null && ui.isCaughtUp -> BankCaughtUpPage(page) { model.choose(BankView.All) }
            page != null -> {
                if (ui.isLoadingPart) RcRouteProgress()
                val button: @Composable () -> Unit = {
                    val button = ui.button
                    val pause = secondsLeft(starter.pause)
                    if (button != null || pause > 0) BottomBar {
                        PauseLine(starter.pause, pause)
                        if (button != null) {
                            RcButton(
                                if (isOffline) "Needs a Connection" else button.title,
                                { scope.launch { model.start(button)?.let(open) } },
                                Modifier.fillMaxWidth().testTag("bank-start"),
                                size = RcButtonSize.Large,
                                icon = if (isOffline) RcIcon.Offline else null,
                                enabled = !isOffline && !starter.isBusy && pause == 0,
                                loading = starter.isBusy && solving == null,
                            )
                        }
                    }
                }
                BankContent(ui, page, isOffline, model, actions, { showsFilter = true }, button)
            }
            failure != null -> TrainPage {
                RcLoadFailure(
                    failure.title,
                    failure.message,
                    isOffline = failure.isOffline,
                    waitSeconds = failure.waitSeconds,
                    loading = ui.whole.isLoading,
                ) { scope.launch { model.whole.load(fresh = true) } }
            }
            else -> BankSkeleton()
        }
    }
    if (showsFilter && page != null) FilterSheet(ui, page.facets, model::choose) { showsFilter = false }
    menuRow?.let { row -> RowMenu(row, actions, { model.remove(row) }) { menuRow = null } }
}

@Composable
private fun RowMenu(row: BankRow, actions: BankActions, onRemove: () -> Unit, onDismiss: () -> Unit) =
    RcSheet(onDismiss, title = "Position") {
        Column {
            val run: (() -> Unit) -> () -> Unit = { action ->
                {
                    onDismiss()
                    action()
                }
            }
            RcSettingsRow("Solve This One", run { actions.solve(row) }, icon = RcIcon.PlayMoves, chevron = false)
            RcSettingsRow("See It in Your Game", run { actions.seeInGame(row) }, icon = RcIcon.TabReview, chevron = false)
            RcSettingsRow(
                "Remove From Bank",
                run(onRemove),
                Modifier.testTag("bank-remove"),
                icon = RcIcon.Remove,
                chevron = false,
                destructive = true,
                last = true,
            )
        }
    }

// The list, and on a wide screen the board beside it

@Composable
private fun BankContent(
    ui: BankUi,
    page: BankPage,
    isOffline: Boolean,
    model: BankViewModel,
    actions: BankActions,
    onFilter: () -> Unit,
    button: @Composable () -> Unit,
) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val wide = maxWidth >= TwoColumnsFrom
    var chosen by rememberSaveable { mutableStateOf<String?>(null) }
    val detail = if (wide) ui.pool.firstOrNull { it.cardRef == chosen } ?: ui.sections.firstOrNull()?.rows?.firstOrNull() else null
    val onSelect: ((BankRow) -> Unit)? = if (wide) ({ chosen = it.cardRef }) else null
    val list: @Composable (Modifier) -> Unit = { modifier ->
        Column(modifier) {
            RcPullToRefresh(model::refresh, Modifier.weight(1f)) {
                BankList(ui, page, isOffline, model, actions, detail?.cardRef, onSelect, onFilter)
            }
            button()
        }
    }
    if (wide) {
        Row(Modifier.fillMaxSize()) {
            Box(Modifier.weight(1f).fillMaxHeight()) { detail?.let { BankDetail(it, actions) } }
            list(Modifier.width(minOf(480.dp, this@BoxWithConstraints.maxWidth * 0.46f)).fillMaxHeight().rcEdges(RcTheme.colors.border, left = true))
        }
    } else {
        list(Modifier.fillMaxSize())
    }
}

@Composable
private fun BankList(
    ui: BankUi,
    page: BankPage,
    isOffline: Boolean,
    model: BankViewModel,
    actions: BankActions,
    selected: String?,
    onSelect: ((BankRow) -> Unit)?,
    onFilter: () -> Unit,
) {
    fun LazyListScope.rows(prefix: String, rows: List<BankRow>) = items(rows, key = { prefix + it.cardRef }, contentType = { "row" }) { row ->
        BankRowItem(row, isSelected = row.cardRef == selected, actions, { (onSelect ?: actions.solve)(row) }, Modifier.animateItem())
    }
    LazyColumn(
        Modifier.fillMaxSize().alpha(if (ui.isLoadingPart) 0.6f else 1f).testTag("bank-list"),
        contentPadding = PaddingValues(bottom = RcSpacing.s16),
    ) {
        item(key = "head") {
            Column(
                Modifier.padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s8),
                verticalArrangement = Arrangement.spacedBy(RcSpacing.s12),
            ) {
                BankTags(page, isOffline)
                BankHead(ui, model::choose, onFilter)
            }
        }
        ui.sections.forEach { section ->
            section.title?.let { title -> stickyHeader(key = title, contentType = "band") { Band(title) } }
            rows("", section.rows)
        }
        if (ui.sections.isEmpty() && !ui.isLoadingPart) {
            item(key = "nothing") {
                Box(Modifier.padding(RcSpacing.screenMargin)) {
                    if (ui.filter.isEmpty) {
                        RcEmptyCard(
                            "Nothing is due right now",
                            "Your positions come back on their schedule.",
                            link = RcAction("Show All Positions") { model.choose(BankView.All) },
                        )
                    } else {
                        RcEmptyCard(
                            "Nothing matches these filters",
                            "Clear a filter to see positions again.",
                            link = RcAction("Clear Filters") { model.choose(BankFilter()) },
                        )
                    }
                }
            }
        }
        if (ui.later.isNotEmpty()) {
            val title = "Scheduled later · ${maxOf(ui.later.size, page.counts.all - page.counts.dueRaw)}"
            stickyHeader(key = title, contentType = "band") { Band(title) }
            rows("later-", ui.later.take(LATER_ROWS))
            item(key = "browse") {
                RcButton(
                    "Browse All ${page.counts.all} Positions",
                    { model.choose(BankView.All) },
                    Modifier.fillMaxWidth().padding(RcSpacing.screenMargin),
                    RcButtonVariant.Secondary,
                )
            }
        }
        if (ui.tail.cursor != null) {
            item(key = "more") {
                LaunchedEffect(ui.pool.size) { model.loadMore() }
                if (ui.tail.hasFailed) {
                    Column(Modifier.fillMaxWidth().padding(RcSpacing.s16), horizontalAlignment = Alignment.CenterHorizontally) {
                        RcText("Couldn’t load more positions.", RcTextRole.Caption, color = RcTheme.colors.textSoft)
                        RcButton("Try Again", model::loadMore, variant = RcButtonVariant.Text, size = RcButtonSize.Small)
                    }
                    return@item
                }
                Row(
                    Modifier.fillMaxWidth().padding(RcSpacing.s16),
                    Arrangement.spacedBy(RcSpacing.s8, Alignment.CenterHorizontally),
                    Alignment.CenterVertically,
                ) {
                    RcSpinner(size = 16.dp)
                    RcText("Loading more positions…", RcTextRole.Caption, color = RcTheme.colors.textSoft)
                }
            }
        }
    }
}

private const val LATER_ROWS = 5

@Composable
private fun BankTags(page: BankPage, isOffline: Boolean) = FlowRow(
    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s6),
    itemVerticalAlignment = Alignment.CenterVertically,
) {
    BankText.tags(page).forEach { (text, isInk) -> RcTag(text, tone = if (isInk) RcTone.Ink else RcTone.Neutral, style = RcTagStyle.Medium) }
    RcOfflineChip(!isOffline)
}

@Composable
private fun BankHead(ui: BankUi, onTab: (BankView) -> Unit, onFilter: () -> Unit) {
    val tabs: @Composable () -> Unit = {
        RcSegmented(
            listOf(BankView.All to "All", BankView.Due to "Due").map { (tab, label) ->
                val count = ui.count(tab)
                RcOption(tab, if (count == null) label else "$label $count", description = if (count == null) label else "$label, $count positions")
            },
            ui.tab,
            onTab,
            "Which positions",
            Modifier.testTag("bank-tabs"),
            fill = false,
        )
    }
    val total: @Composable (Modifier) -> Unit = { RcText(ui.total, RcTextRole.Rating, it, color = RcTheme.colors.textSoft) }
    val filter: @Composable () -> Unit = {
        val count = ui.filter.count
        Row(
            Modifier
                .heightIn(min = RcSize.touchTarget)
                .border(RcStroke.hairline, RcTheme.colors.borderStrong)
                .clickable(role = Role.Button, onClick = onFilter)
                .testTag("bank-filter")
                .semantics(mergeDescendants = true) { contentDescription = if (count > 0) "Filter, $count on" else "Filter" }
                .padding(horizontal = RcSpacing.s12),
            Arrangement.spacedBy(RcSpacing.s6),
            Alignment.CenterVertically,
        ) {
            RcIconImage(RcIcon.Filter, tint = RcTheme.colors.text)
            RcText("Filter", RcTextRole.ButtonSecondary, Modifier.clearAndSetSemantics {}, color = RcTheme.colors.text)
            RcCountBadge(count)
        }
    }
    if (isLargeText) {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            tabs()
            total(Modifier)
            filter()
        }
    } else {
        Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12), verticalAlignment = Alignment.CenterVertically) {
            tabs()
            total(Modifier.weight(1f))
            filter()
        }
    }
}

@Composable
private fun Band(title: String) = RcOverline(
    title,
    Modifier
        .fillMaxWidth()
        .background(RcTheme.colors.bg)
        .background(RcTheme.colors.fill)
        .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s8),
)

private val SquarePair?.move: UciMove? get() = this?.let { UciMove.parse(it.from + it.to) }

@Composable
private fun BankRowItem(row: BankRow, isSelected: Boolean, actions: BankActions, onOpen: () -> Unit, modifier: Modifier) {
    val colors = RcTheme.colors
    val menu = actions.menu
    val spoken = BankText.spoken(row)
    Row(
        modifier
            .fillMaxWidth()
            .background(if (isSelected) colors.accentSelection else Color.Transparent)
            .rcEdges(colors.borderSubtle, bottom = true),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier
                .weight(1f)
                .clickable(role = Role.Button, onClick = onOpen)
                .testTag("bank-row")
                .clearAndSetSemantics {
                    contentDescription = spoken
                    role = Role.Button
                    selected = isSelected
                    onClick("Solve this position") {
                        onOpen()
                        true
                    }
                }
                .padding(start = RcSpacing.screenMargin, end = if (menu == null) RcSpacing.screenMargin else RcSpacing.s4)
                .padding(vertical = RcSpacing.s8),
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(contentAlignment = Alignment.Center) {
                RcMiniBoard(row.fen, "", orientation = row.orient, lastMove = row.lastMove.move)
                if (actions.solving == row.cardRef) {
                    Box(Modifier.size(RcBoardTokens.miniDefault.dp).background(colors.bg.copy(alpha = 0.6f)), contentAlignment = Alignment.Center) {
                        RcSpinner(size = 20.dp)
                    }
                }
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
                    verticalArrangement = Arrangement.spacedBy(RcSpacing.s4),
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) {
                    RcOverline(row.theme.label, heading = false)
                    val next = row.nextLabel
                    if (row.isDue) RcTag("Due", tone = RcTone.Warn) else if (next != null) RcText(next, RcTextRole.Rating, color = colors.textSoft)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s6), verticalAlignment = Alignment.CenterVertically) {
                    RcGradeBadge(TrainText.grade(row.judgement))
                    RcText(BankText.played(row), RcTextRole.UiStrong, color = colors.text)
                }
                GameText(BankText.game(row))
                MasteryDots(row.mastery)
            }
        }
        if (menu != null) {
            RcIconButton(RcIcon.More, "More for ${row.theme.label}, move ${row.moveNo}", Modifier.padding(end = RcSpacing.s4)) { menu(row) }
        }
    }
}

@Composable
private fun GameText(text: String) = BasicText(
    text,
    style = RcTheme.type.caption.copy(color = RcTheme.colors.textSoft),
    maxLines = if (isLargeText) Int.MAX_VALUE else 1,
    overflow = TextOverflow.Ellipsis,
)

@Composable
private fun MasteryDots(mastery: Int) = Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
    val colors = RcTheme.colors
    repeat(MASTERY) { i ->
        val isOn = i < mastery
        Spacer(
            Modifier
                .size(7.dp)
                .background(if (isOn) colors.accent else Color.Transparent, CircleShape)
                .border(RcStroke.hairline, if (isOn) colors.accent else colors.borderStrong, CircleShape),
        )
    }
}

private const val MASTERY = 5

/** The words and the two buttons under the board. */
private val DetailWords = 180.dp
private val LeastDetailBoard = 280.dp

@Composable
private fun BankDetail(row: BankRow, actions: BankActions) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val room = maxHeight - RcSpacing.s20 * 2
    // With its words in view where they fit; on a phone on its side at least the whole board.
    val board = (if (room - DetailWords >= LeastDetailBoard) room - DetailWords else room).coerceIn(160.dp, 560.dp)
    BankDetail(row, board, actions)
}

@Composable
private fun BankDetail(row: BankRow, board: Dp, actions: BankActions) = Column(
    Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(RcSpacing.s20),
    verticalArrangement = Arrangement.spacedBy(RcSpacing.s16),
) {
    val colors = RcTheme.colors
    RcBoardPicture(
        BoardModel(row.fen, row.orient, row.lastMove.move),
        BankText.board(row),
        Modifier.widthIn(max = board).fillMaxWidth(),
        BoardLook.Live,
    )
    RcOverline(row.theme.label)
    Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
        RcGradeBadge(TrainText.grade(row.judgement))
        RcText(BankText.played(row), RcTextRole.UiStrong, color = colors.text)
    }
    RcText(BankText.game(row), RcTextRole.Ui, color = colors.textSoft)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcButton("Solve This One", { actions.solve(row) }, icon = RcIcon.PlayMoves, loading = actions.solving == row.cardRef)
        RcButton("See It in Your Game", { actions.seeInGame(row) }, variant = RcButtonVariant.Secondary)
    }
}

// Filters

/** Chips of theme, phase and whose mistake it was. Each tap applies at once (07 section 5.2). */
@Composable
private fun FilterSheet(ui: BankUi, facets: BankFacets, onChoose: (BankFilter) -> Unit, onDismiss: () -> Unit) = RcSheet(
    onDismiss,
    title = "Filter Positions",
    footer = {
        ButtonRow(
            { modifier ->
                RcButton(
                    "Clear All",
                    { onChoose(BankFilter()) },
                    modifier,
                    RcButtonVariant.Secondary,
                    RcButtonSize.Large,
                    enabled = !ui.filter.isEmpty,
                )
            },
            { modifier -> RcButton(BankText.show(ui.matching), onDismiss, modifier.testTag("filter-show"), size = RcButtonSize.Large) },
        )
    },
) {
    val filter = ui.filter
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s20)) {
        if (!filter.isEmpty) {
            Chips("Active") {
                filter.theme?.let { RcRemovableChip(facets.theme.label(it), { onChoose(filter.copy(theme = null)) }) }
                filter.phase?.let { RcRemovableChip(facets.phase.label(it.key), { onChoose(filter.copy(phase = null)) }) }
                filter.source?.let { RcRemovableChip(facets.source.label(it.key), { onChoose(filter.copy(source = null)) }) }
            }
        }
        FacetChips("Theme", facets.theme, filter.theme) { onChoose(filter.copy(theme = it)) }
        FacetChips("Phase", facets.phase, filter.phase?.key) { key ->
            onChoose(filter.copy(phase = GamePhase.entries.firstOrNull { it.key == key }))
        }
        FacetChips("Source", facets.source, filter.source?.key) { key ->
            onChoose(filter.copy(source = BankSource.entries.firstOrNull { it.key == key }))
        }
    }
}

private fun List<Facet>.label(key: String): String = firstOrNull { it.key == key }?.label ?: key

@Composable
private fun Chips(title: String, content: @Composable () -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
    RcOverline(title)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) { content() }
}

@Composable
private fun FacetChips(title: String, facets: List<Facet>, selected: String?, onSelect: (String?) -> Unit) {
    if (facets.isEmpty()) return
    Chips(title) {
        facets.forEach { facet ->
            val isOn = facet.key == selected
            RcChip(
                "${facet.label} ${facet.n}",
                isOn,
                { onSelect(if (isOn) null else facet.key) },
                Modifier.testTag("filter-${facet.key}"),
                description = "${facet.label}, ${facet.n} ${TrainText.plural(facet.n, "position")}",
            )
        }
    }
}

// Without a list

@Composable
private fun BankEmptyPage(page: BankPage) = Column(Modifier.fillMaxSize()) {
    val navigator = LocalNavigator.current
    val colors = RcTheme.colors
    TrainPage(Modifier.weight(1f)) {
        RcArtImage(RcArt.EmptyBank, Modifier.align(Alignment.CenterHorizontally))
        Row(
            Modifier.fillMaxWidth().border(RcStroke.hairline, colors.border).padding(RcSpacing.s12).semantics(mergeDescendants = true) {},
            horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RcMiniBoard(EXAMPLE, "", Modifier.alpha(0.55f), size = 72.dp)
            Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s4)) {
                RcOverline("Example", heading = false)
                RcText("Loose piece", RcTextRole.UiStrong, color = colors.text)
                RcText("vs your opponent · move 19", RcTextRole.Caption, color = colors.textSoft)
            }
        }
        RcText(
            "Your mistakes will land here after you review a game",
            RcTextRole.SectionSerif,
            Modifier.semantics { heading() },
            color = colors.text,
        )
        RcText(
            "Every review adds the moments where a better move was there. Each one comes back on a schedule until you find it every time.",
            RcTextRole.Body,
            color = colors.textSoft,
        )
        val links = page.emptyCtas
        val game = links?.lastGame
        if (links != null && (game != null || !links.hasLinkedAccount)) {
            RcCard(padding = 0.dp) {
                if (game != null) {
                    RcHubRow(
                        "Review Your Last Game",
                        { navigator.push(AppRoute.Review(game.gameRef, source = "bank")) },
                        subtitle = "vs ${game.opponent} · ${if (game.reviewed) "reviewed" else "not reviewed yet"}",
                        icon = RcIcon.TabReview,
                        last = links.hasLinkedAccount,
                    )
                }
                if (!links.hasLinkedAccount) {
                    RcHubRow(
                        "Import Games From Chess.com or Lichess",
                        { navigator.push(AppRoute.SettingsDetail(SettingsSection.Connected)) },
                        subtitle = "We find mistakes in your last 100 games",
                        icon = RcIcon.Download,
                        last = true,
                    )
                }
            }
        }
    }
    BottomBar {
        RcButton(
            "Play a Game to Fill Your Bank",
            { navigator.push(AppRoute.Play()) },
            Modifier.fillMaxWidth(),
            size = RcButtonSize.Large,
            icon = RcIcon.PlayMoves,
        )
    }
}

private const val EXAMPLE = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 0 19"

@Composable
private fun BankCaughtUpPage(page: BankPage, onBrowse: () -> Unit) = Column(Modifier.fillMaxSize()) {
    val navigator = LocalNavigator.current
    val lesson = page.lesson
    val focus = page.focusTheme
    TrainPage(Modifier.weight(1f)) {
        BankTags(page, isOffline = false)
        RcEmptyState("All caught up", BankText.caughtUp(page), art = RcArt.CaughtUp)
        RcCard(padding = 0.dp) {
            if (lesson != null) {
                RcHubRow(
                    "Legend lesson on your top theme",
                    { navigator.open(lesson.href) },
                    subtitle = "${lesson.title} · ${lesson.minutes} min",
                    icon = RcIcon.TabLearn,
                )
            }
            RcHubRow(
                "Browse All ${page.counts.all} Positions",
                onBrowse,
                Modifier.testTag("bank-browse"),
                icon = RcIcon.MistakeBank,
                last = true,
            )
        }
    }
    if (focus != null) {
        BottomBar {
            RcButton(
                "Train ${focus.label} While You Wait",
                { navigator.push(AppRoute.TrainSession(SessionStart.Puzzles(theme = focus.key, source = SessionSource.Bank))) },
                Modifier.fillMaxWidth(),
                size = RcButtonSize.Large,
                icon = RcIcon.Puzzles,
            )
        }
    }
}

@Composable
private fun BankSkeleton() = TrainPage {
    RcSkeletonRegion {
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s16)) {
            RcSkeleton(Modifier.size(220.dp, 20.dp))
            RcSkeleton(Modifier.fillMaxWidth().height(RcSize.touchTarget))
            repeat(7) {
                Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                    RcSkeleton(Modifier.size(RcBoardTokens.miniDefault.dp))
                    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                        RcSkeleton(Modifier.size(180.dp, 12.dp))
                        RcSkeleton(Modifier.size(120.dp, 12.dp))
                    }
                }
            }
        }
    }
}
