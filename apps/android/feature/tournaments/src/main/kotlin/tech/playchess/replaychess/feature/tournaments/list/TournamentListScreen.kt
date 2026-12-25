package tech.playchess.replaychess.feature.tournaments.list

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.flow.drop
import tech.playchess.replaychess.core.board.RcMiniBoard
import tech.playchess.replaychess.core.data.model.TournamentPhase
import tech.playchess.replaychess.core.data.route.AppRoute
import tech.playchess.replaychess.core.data.route.TournamentListTab
import tech.playchess.replaychess.core.data.service.LoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcButton
import tech.playchess.replaychess.core.designsystem.component.RcButtonVariant
import tech.playchess.replaychess.core.designsystem.component.RcCard
import tech.playchess.replaychess.core.designsystem.component.RcEmptyState
import tech.playchess.replaychess.core.designsystem.component.RcField
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcInputKind
import tech.playchess.replaychess.core.designsystem.component.RcLoadFailure
import tech.playchess.replaychess.core.designsystem.component.RcOption
import tech.playchess.replaychess.core.designsystem.component.RcOverline
import tech.playchess.replaychess.core.designsystem.component.RcPageHeader
import tech.playchess.replaychess.core.designsystem.component.RcProgressBar
import tech.playchess.replaychess.core.designsystem.component.RcPullToRefresh
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRow
import tech.playchess.replaychess.core.designsystem.component.RcTabs
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTextField
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.shell.LocalRcOverlays
import tech.playchess.replaychess.core.designsystem.shell.RcTopBarContent
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import tech.playchess.replaychess.feature.tournaments.support.ArenaCopy
import tech.playchess.replaychess.feature.tournaments.support.ArenaRow
import tech.playchess.replaychess.feature.tournaments.support.FollowWays
import tech.playchess.replaychess.feature.tournaments.support.MineTag
import tech.playchess.replaychess.feature.tournaments.support.PhaseTag
import tech.playchess.replaychess.feature.tournaments.support.TWO_COLUMNS_FROM
import tech.playchess.replaychess.feature.tournaments.support.WideButton
import tech.playchess.replaychess.feature.tournaments.support.isLargeText
import tech.playchess.replaychess.feature.tournaments.support.isRunning
import tech.playchess.replaychess.feature.tournaments.support.phaseAt

@Composable
internal fun TournamentListScreen(route: AppRoute.Tournaments) {
    val model = hiltViewModel<TournamentListModel, TournamentListModel.Factory> { it.create(route) }
    val state by model.state.collectAsStateWithLifecycle()
    val overlays = LocalRcOverlays.current
    FollowWays(model.ways)
    LifecycleStartEffect(model) {
        model.load()
        onStopOrDispose {}
    }
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(model, owner, state.now, state.rows.size) {
        owner.repeatOnLifecycle(Lifecycle.State.STARTED) { model.followPhases() }
    }
    RcTopBarContent(actions = {
        RcIconButton(RcIcon.CopyLink, "Join With an Invite Link", Modifier.testTag("tournaments-invite")) {
            overlays.sheet("Join With an Invite Link", scrolls = false) { InviteForm(model) }
        }
    })
    TournamentListPage(state, model)
}

@Composable
internal fun TournamentListPage(state: TournamentListState, model: TournamentListModel) =
    BoxWithConstraints(Modifier.fillMaxSize().background(RcTheme.colors.bg)) {
        val isWide = maxWidth >= TWO_COLUMNS_FROM
        val panel = (maxWidth * 0.42f).coerceIn(340.dp, 460.dp)
        Row(Modifier.fillMaxSize()) {
            RcPullToRefresh(model::reload, Modifier.weight(1f).fillMaxHeight()) { ArenaList(state, model, isWide) }
            val open = state.open
            if (isWide && open != null) {
                Box(
                    Modifier
                        .width(panel)
                        .fillMaxHeight()
                        .rcEdges(RcTheme.colors.border, left = true)
                        .verticalScroll(rememberScrollState())
                        .padding(RcSpacing.s16),
                ) { ArenaCardView(open, state, model, isWide = true) }
            }
        }
    }

@Composable
private fun ArenaList(state: TournamentListState, model: TournamentListModel, isWide: Boolean) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = RcSpacing.s24)) {
        item("header") { RcPageHeader("Tournaments") }
        stickyHeader("tabs") {
            RcTabs(
                TournamentListTab.entries.map { RcOption(it, it.title, detail = state.count(it).takeIf { n -> n > 0 }?.toString()) },
                state.tab ?: TournamentListTab.Live,
                model::choose,
                Modifier.background(RcTheme.colors.bg),
            )
        }
        if (state.showsCancelled) place("cancelled") { RcBanner(ArenaCopy.CANCELLED_NOTICE) }
        val failure = state.failure
        when {
            state.page != null -> rows(state, model, isWide)
            failure != null -> item("failed") {
                val words = LoadFailure.of(failure, "the tournaments")
                RcLoadFailure(
                    words.title,
                    words.message,
                    isOffline = words.isOffline,
                    waitSeconds = words.waitSeconds,
                    onRetry = model::retry,
                )
            }
            else -> place("skeleton") { ListSkeleton() }
        }
    }
}

/** An item with the margins of the screen. */
private fun LazyListScope.place(key: String, content: @Composable () -> Unit) = item(key) {
    Box(Modifier.padding(horizontal = RcSpacing.screenMargin).padding(top = RcSpacing.s12)) { content() }
}

private fun LazyListScope.rows(state: TournamentListState, model: TournamentListModel, isWide: Boolean) {
    if (state.isStale) {
        place("stale") {
            RcBanner("This list may be out of date.", tone = RcBannerTone.Warn, actionLabel = "Try Again", onAction = model::retry)
        }
    }
    if (state.rows.isEmpty()) {
        place("empty") {
            val tab = state.tab ?: TournamentListTab.Live
            RcEmptyState(
                tab.emptyTitle,
                "New arenas open most evenings.",
                art = RcArt.EmptyTournaments,
                action = RcAction("See Past Results", onClick = { model.choose(TournamentListTab.Finished) })
                    .takeIf { tab != TournamentListTab.Finished },
            )
        }
    }
    items(state.rows, key = { "row-${it.slug}" }) { row ->
        val isOpen = row.slug == state.open?.slug
        val place = Modifier.padding(horizontal = RcSpacing.screenMargin).padding(top = RcSpacing.s8)
        if (!isWide && isOpen) {
            Box(place) { ArenaCardView(row, state, model, isWide = false) }
        } else {
            ArenaRowView(row, state.now, isSelected = isOpen, place) { if (isOpen) model.open(row) else model.select(row) }
        }
    }
    if (state.page?.cursor != null) {
        place("more") {
            WideButton(
                if (state.moreFailed) "Try Again" else "Show More",
                model::loadMore,
                variant = RcButtonVariant.Secondary,
                loading = state.isLoadingMore,
                loadingLabel = "Loading…",
            )
        }
    }
}

private val TournamentListTab.title: String get() = name

private val TournamentListTab.emptyTitle: String
    get() = when (this) {
        TournamentListTab.Live -> "No Tournaments Right Now"
        TournamentListTab.Upcoming -> "Nothing Scheduled Yet"
        TournamentListTab.Finished -> "No Finished Tournaments"
    }

/** One arena in the list: its position, its name, when. */
@Composable
private fun ArenaRowView(row: ArenaRow, now: Long, isSelected: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val colors = RcTheme.colors
    val large = isLargeText()
    val tags = @Composable { alignment: Alignment.Horizontal ->
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s4), horizontalAlignment = alignment) {
            PhaseTag(row.card.phaseAt(now))
            if (row.isMine) MineTag(row.card.visibility)
        }
    }
    Row(
        modifier
            .fillMaxWidth()
            .testTag("arena-${row.slug}")
            .background(if (isSelected) colors.fill else colors.surface)
            .border(RcStroke.hairline, if (isSelected) colors.borderStrong else colors.border)
            .clickable(onClickLabel = if (isSelected) "open the tournament" else "show its position and rules", role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { if (isSelected) selected = true }
            .padding(RcSpacing.sheetGap),
        Arrangement.spacedBy(RcSpacing.s12),
        Alignment.CenterVertically,
    ) {
        RcMiniBoard(row.card.source.fen, "", Modifier.clearAndSetSemantics {}, size = ROW_BOARD)
        Column(Modifier.weight(1f), Arrangement.spacedBy(RcSpacing.s2)) {
            RcText(row.card.name, RcTextRole.ButtonAuth, color = colors.text)
            RcText("${row.card.clock.label} · ${ArenaCopy.whenText(row.card, now)}", RcTextRole.Caption, color = colors.textSoft)
            if (large) tags(Alignment.Start)
        }
        if (!large) tags(Alignment.End)
    }
}

private val ROW_BOARD = 48.dp
private val CARD_BOARD = 96.dp
private val PANEL_BOARD = 120.dp

/** The chosen arena: its position, its words, how full it is and the way in. */
@Composable
private fun ArenaCardView(row: ArenaRow, state: TournamentListState, model: TournamentListModel, isWide: Boolean) {
    val card = row.card
    val phase = card.phaseAt(state.now)
    val colors = RcTheme.colors
    RcCard(Modifier.testTag("arena-card"), gap = RcSpacing.s12, border = colors.borderStrong) {
        val board = @Composable { RcMiniBoard(card.source.fen, ArenaCopy.board(card.source), size = if (isWide) PANEL_BOARD else CARD_BOARD) }
        val words = @Composable { modifier: Modifier ->
            Column(modifier, Arrangement.spacedBy(RcSpacing.s4)) {
                Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8), verticalAlignment = Alignment.CenterVertically) {
                    PhaseTag(phase)
                    if (row.isMine) MineTag(card.visibility)
                }
                RcText(card.name, RcTextRole.CardSerif, Modifier.semantics { heading() }, color = colors.text)
                RcText("${card.clock.label} · ${ArenaCopy.whenText(card, state.now)}", RcTextRole.Ui, color = colors.textSoft)
                RcText(
                    if (card.positionsCount > 1) "${card.source.label}, and ${card.positionsCount - 1} more" else card.source.label,
                    RcTextRole.Ui,
                    color = colors.textSoft,
                )
            }
        }
        if (isLargeText()) {
            board()
            words(Modifier.fillMaxWidth())
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                board()
                words(Modifier.weight(1f))
            }
        }
        if (card.description.isNotEmpty()) RcText(card.description, RcTextRole.ButtonSecondary, color = colors.text)
        val cap = card.cap.takeIf { phase != TournamentPhase.Finished }
        val places = ArenaCopy.places(card.players, cap)
        Column(Modifier.clearAndSetSemantics { contentDescription = places }, Arrangement.spacedBy(RcSpacing.s6)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                RcOverline("Players", Modifier.weight(1f), heading = false)
                RcText(if (cap == null) "${card.players}" else "${card.players} / $cap", RcTextRole.Rating, color = colors.text)
            }
            if (cap != null) RcProgressBar(card.players / maxOf(cap, 1).toFloat(), "Places taken")
        }
        Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
            state.action(row)?.let { action ->
                WideButton(action.title, { model.open(row) }, Modifier.testTag("arena-open"), trailingIcon = RcIcon.Forward)
            }
            if (phase.isRunning) WideButton("Watch the Top Board", { model.watchTopBoard(row) }, variant = RcButtonVariant.Secondary)
        }
    }
}

/** The sheet "Join With an Invite Link". */
@Composable
private fun InviteForm(model: TournamentListModel) {
    val overlays = LocalRcOverlays.current
    val text = rememberTextFieldState()
    var problem by remember { mutableStateOf<String?>(null) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(text) { snapshotFlow { text.text.toString() }.drop(1).collect { problem = null } }
    LaunchedEffect(focus) { focus.requestFocus() }
    val open = {
        val route = model.inviteRoute(text.text.toString())
        if (route == null) {
            problem = "That isn’t an invite link or code. Codes are 8 letters and digits."
        } else {
            overlays.closeSheet()
            model.openInvite(route)
        }
    }
    Column(
        Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = RcSpacing.sheetPadding, vertical = RcSpacing.s16)
            .imePadding()
            .navigationBarsPadding(),
        Arrangement.spacedBy(RcSpacing.s16),
    ) {
        RcField("Link or Code", hint = "The full link, or its 8-character code.", error = problem) {
            RcTextField(
                text,
                "Link or Code",
                Modifier.focusRequester(focus).testTag("invite-field"),
                placeholder = "Paste the link or code",
                kind = RcInputKind.Username,
                imeAction = ImeAction.Go,
                leading = RcIcon.CopyLink,
                trailing = if (text.text.isEmpty()) null else ({ RcIconButton(RcIcon.Close, "Clear", small = true) { text.clearText() } }),
                onSubmit = open,
            )
        }
        WideButton("Open Invite", open, Modifier.testTag("invite-open"), enabled = text.text.isNotBlank())
    }
}

@Composable
private fun ListSkeleton() = RcSkeletonRegion {
    Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
        RcCard(gap = RcSpacing.s12) {
            Row(horizontalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
                RcSkeleton(Modifier.size(CARD_BOARD))
                Column(verticalArrangement = Arrangement.spacedBy(RcSpacing.s8)) {
                    RcSkeleton(Modifier.size(56.dp, RcSpacing.s16))
                    RcSkeleton(Modifier.widthIn(max = 160.dp).fillMaxWidth().height(RcSpacing.s24))
                    RcSkeleton(Modifier.widthIn(max = 120.dp).fillMaxWidth().height(RcSpacing.s12))
                }
            }
            RcSkeleton(Modifier.fillMaxWidth().height(RcSpacing.s12))
            RcSkeleton(Modifier.fillMaxWidth().height(RcSize.buttonLarge))
        }
        repeat(3) { RcSkeletonRow() }
    }
}
