package tech.playchess.replaychess.feature.learn.support

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImagePainter
import coil3.compose.rememberAsyncImagePainter
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.designsystem.component.RcAction
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcAvatarView
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcBanner
import tech.playchess.replaychess.core.designsystem.component.RcBannerTone
import tech.playchess.replaychess.core.designsystem.component.RcErrorState
import tech.playchess.replaychess.core.designsystem.component.RcIconButton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonBoard
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcArt
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcChromeFontScale
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** The room a Learn screen has, without the bars. */
@Immutable
internal data class LearnWindow(
    val width: Dp,
    val height: Dp,
    /** The text is so large that buttons and facts stand below each other instead of side by side. */
    val hasLargeText: Boolean,
) {
    /** Two columns: the board or the head on the left, the words on the right. */
    fun isWide(from: Dp): Boolean = width >= from && !hasLargeText
}

/** How wide a board beside its words is: about half, never larger than the tablet board, and low enough to see all of it. */
internal fun LearnWindow.stageWidth(beside: Dp): Dp =
    minOf(RcSize.maxBoardReview, width * 0.52f, (height - beside).coerceAtLeast(RcSize.minBoard))

/** From this text size on, rows of buttons turn into columns. */
private const val LARGE_TEXT = 1.45f

@Composable
internal fun hasLargeText(): Boolean = LocalDensity.current.fontScale >= LARGE_TEXT

/**
 * The frame of a Learn screen: pull down to load again, and the main action pinned to the bottom.
 *
 * @param content gets the room above [bottom] and scrolls itself
 */
@Composable
internal fun LearnPage(
    modifier: Modifier = Modifier,
    isRefreshing: Boolean = false,
    onRefresh: (() -> Unit)? = null,
    bottom: (@Composable (LearnWindow) -> Unit)? = null,
    content: @Composable (LearnWindow) -> Unit,
) {
    BoxWithConstraints(modifier.fillMaxSize()) {
        val window = LearnWindow(maxWidth, maxHeight, hasLargeText())
        Column(Modifier.fillMaxSize().imePadding()) {
            Box(Modifier.weight(1f).fillMaxWidth()) {
                if (onRefresh == null) content(window) else Refreshable(isRefreshing, onRefresh) { content(window) }
            }
            bottom?.invoke(window)
        }
    }
}

@Composable
private fun Refreshable(isRefreshing: Boolean, onRefresh: () -> Unit, content: @Composable () -> Unit) {
    val pull = rememberPullToRefreshState()
    PullToRefreshBox(
        isRefreshing = isRefreshing,
        onRefresh = onRefresh,
        modifier = Modifier.fillMaxSize(),
        state = pull,
        indicator = {
            PullToRefreshDefaults.Indicator(
                state = pull,
                isRefreshing = isRefreshing,
                modifier = Modifier.align(Alignment.TopCenter),
                containerColor = RcTheme.colors.surfaceElevated,
                color = RcTheme.colors.accent,
            )
        },
    ) { content() }
}

/**
 * A page that is one column of blocks.
 *
 * @param insets true when nothing stands between the end of the page and the system's navigation
 */
@Composable
internal fun LearnColumn(
    modifier: Modifier = Modifier,
    state: ScrollState = rememberScrollState(),
    insets: Boolean = false,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier.fillMaxSize().verticalScroll(state).then(if (insets) Modifier.navigationBarsPadding() else Modifier),
        content = content,
    )
}

/** A board of the size it will have, and its [words], while they load. */
@Composable
internal fun StageSkeleton(
    isWide: Boolean,
    board: Dp,
    bar: Dp,
    margin: PaddingValues = PaddingValues(RcSpacing.screenMargin),
    words: @Composable ColumnScope.() -> Unit,
) = RcSkeletonRegion {
    val gaps = Arrangement.spacedBy(RcSpacing.s12)
    if (isWide) {
        Centred(1_120.dp) {
            Row(Modifier.padding(margin), Arrangement.spacedBy(RcSpacing.s32)) {
                RcSkeletonBoard(Modifier.width(board).padding(vertical = bar))
                Column(Modifier.weight(1f).padding(top = bar), gaps, content = words)
            }
        }
    } else {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            RcSkeletonBoard(Modifier.width(board).padding(vertical = bar))
            Column(Modifier.fillMaxWidth().padding(margin), gaps, content = words)
        }
    }
}

/** A page of cards: one column on a phone, up to four on a tablet. */
@Composable
internal fun LearnGrid(state: LazyGridState, minCard: Dp, content: LazyGridScope.() -> Unit) {
    // A larger text needs a wider card.
    val card = minCard * LocalDensity.current.fontScale.coerceAtLeast(1f)
    LazyVerticalGrid(
        columns = GridCells.Adaptive(card),
        modifier = Modifier.fillMaxSize(),
        state = state,
        contentPadding = PaddingValues(RcSpacing.screenMargin),
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        content = content,
    )
}

/** Something as wide as the page between the cards. */
internal fun LazyGridScope.wide(key: String, content: @Composable () -> Unit) {
    item(key = key, span = { GridItemSpan(maxLineSpan) }, contentType = key) { content() }
}

/** Fills the width up to [max] and stands in the middle of a wider page. */
@Composable
internal fun Centred(max: Dp, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Box(modifier.fillMaxWidth(), contentAlignment = Alignment.TopCenter) { Box(Modifier.widthIn(max = max).fillMaxWidth()) { content() } }
}

/**
 * One or two buttons: side by side when both labels fit on one line, else below each other (a narrow phone, the words
 * beside a board on a tablet, very large text), so that no label is cut or broken.
 *
 * @param equal both share the width when their labels allow it; else [first] takes what [second] leaves
 * @param isElastic [first] has no width of its own (a field to type in): it stays beside [second] whatever it holds
 */
@Composable
internal fun LearnButtons(
    modifier: Modifier = Modifier,
    equal: Boolean = false,
    isElastic: Boolean = false,
    second: (@Composable (Modifier) -> Unit)? = null,
    first: @Composable (Modifier) -> Unit,
) {
    val hasLargeText = hasLargeText()
    Layout(
        content = {
            first(Modifier)
            second?.invoke(Modifier)
        },
        modifier.fillMaxWidth(),
    ) { buttons, constraints ->
        val width = constraints.maxWidth
        val gap = RcSpacing.targetGap.roundToPx()
        val other = buttons.getOrNull(1)?.maxIntrinsicWidth(Constraints.Infinity) ?: 0
        val own = if (isElastic) 0 else buttons.first().maxIntrinsicWidth(Constraints.Infinity)
        val isRow = buttons.size == 2 && !hasLargeText && own + gap + other <= width
        val widths = when {
            !isRow -> buttons.map { width }
            equal && maxOf(own, other) * 2 + gap <= width -> ((width - gap) / 2).let { listOf(it, width - gap - it) }
            else -> listOf(width - gap - other, other)
        }
        val placed = buttons.mapIndexed { at, button -> button.measure(Constraints(widths[at], widths[at])) }
        if (isRow) {
            val height = placed.maxOf { it.height }
            layout(width, height) {
                var x = 0
                placed.forEach {
                    it.placeRelative(x, (height - it.height) / 2)
                    x += it.width + gap
                }
            }
        } else {
            val between = RcSpacing.s8.roundToPx()
            layout(width, placed.sumOf { it.height } + between * (placed.size - 1)) {
                var y = 0
                placed.forEach {
                    it.placeRelative(0, y)
                    y += it.height + between
                }
            }
        }
    }
}

/**
 * The main action of a page, always in reach.
 *
 * @param note a line below the buttons. It goes when the text is very large
 * @param insets true on a screen without the bars of the shell
 */
@Composable
internal fun LearnActions(note: String? = null, insets: Boolean = false, content: @Composable () -> Unit) {
    val colors = RcTheme.colors
    Box(
        Modifier
            .fillMaxWidth()
            .background(colors.bg)
            .rcEdges(colors.border, top = true)
            .then(if (insets) Modifier.navigationBarsPadding() else Modifier),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            Modifier
                .widthIn(max = 640.dp)
                .fillMaxWidth()
                .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s12),
            verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            content()
            if (note != null && !hasLargeText()) RcText(note, RcTextRole.Caption, color = colors.textSoft, textAlign = TextAlign.Center)
        }
    }
}

/** The page shows what is on the phone. */
@Composable
internal fun OfflineNote(onRetry: () -> Unit, modifier: Modifier = Modifier) = RcBanner(
    "You’re offline. This page still works, but playing and opening new pages need a connection.",
    modifier,
    tone = RcBannerTone.Warn,
    icon = RcIcon.Offline,
    actionLabel = "Try Again",
    onAction = onRetry,
)

/** An answer that did not come, in the words of this screen. */
@Composable
internal fun LoadFailure(
    error: ApiError,
    title: String,
    body: String,
    onRetry: () -> Unit,
    isRetrying: Boolean = false,
    link: RcAction? = null,
) {
    val retry = RcAction("Try Again", RcIcon.Retry, loading = isRetrying, onClick = onRetry)
    when {
        error.isConnectionProblem -> RcErrorState(
            "You’re Offline",
            "This page isn’t on your device yet. Connect to the internet and try again.",
            art = RcArt.Offline,
            icon = RcIcon.Offline,
            action = retry,
            link = link,
        )
        error.code == ApiErrorCode.RATE_LIMITED || error.code == ApiErrorCode.FAIR_USE_LIMIT ->
            RcErrorState("Too Many Requests", "Wait a moment, then try again.", action = retry, link = link)
        else -> RcErrorState(title, body, action = retry, link = link)
    }
}

/** A button of the top bar that opens the search. */
@Composable
internal fun SearchButton(onClick: () -> Unit) = RcIconButton(RcIcon.Search, "Search", onClick = onClick)

/** A legend's picture: the licensed portrait, else the initials on ink. The name stands beside it, so TalkBack skips it. */
@Composable
internal fun LegendPortrait(name: String, url: String?, modifier: Modifier = Modifier, size: Dp = RcSize.avatarL) {
    val picture = if (url == null) null else {
        val painter = rememberAsyncImagePainter(url)
        val state by painter.state.collectAsState()
        painter.takeIf { state is AsyncImagePainter.State.Success }
    }
    RcAvatarView(name, modifier, size = size, style = RcAvatarStyle.Ink, picture = picture)
}

/** A row of a list: grey while it is pressed, and with a bar on the left when it is the chosen one. */
@Composable
internal fun Modifier.learnRow(isSelected: Boolean = false, label: String? = null, onClick: () -> Unit): Modifier {
    val colors = RcTheme.colors
    return this
        .background(if (isSelected) colors.fill else Color.Transparent)
        .then(if (isSelected) Modifier.rcEdges(colors.accent, left = true, width = RcStroke.rule) else Modifier)
        .clickable(onClickLabel = label, role = Role.Button, onClick = onClick)
}

/** Facts that belong together and may take more than one line, such as tags. */
@Composable
internal fun FlowTags(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    FlowRow(
        modifier,
        horizontalArrangement = Arrangement.spacedBy(RcSpacing.s8),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    ) { content() }
}

/**
 * The bar under a board that is stepped through: small buttons around the main one, 64 high. When the text is very large the
 * main button has a line of its own.
 *
 * @param onGround with its own ground and a line above; false beside a board on a tablet
 */
@Composable
internal fun LearnTransport(
    modifier: Modifier = Modifier,
    onGround: Boolean = true,
    insets: Boolean = false,
    leading: @Composable RowScope.() -> Unit,
    trailing: @Composable RowScope.() -> Unit,
    main: @Composable (Modifier) -> Unit,
) {
    val colors = RcTheme.colors
    val ground = if (onGround) {
        Modifier.background(colors.surface).rcEdges(colors.border, top = true).padding(horizontal = RcSpacing.screenMargin)
    } else {
        Modifier
    }
    Column(
        modifier
            .fillMaxWidth()
            .then(ground)
            .then(if (insets) Modifier.navigationBarsPadding() else Modifier)
            .heightIn(min = RcSize.reviewBar)
            .padding(vertical = RcSpacing.s8),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s8),
    ) {
        val large = hasLargeText()
        if (large) main(Modifier.fillMaxWidth())
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(RcSpacing.targetGap), Alignment.CenterVertically) {
            leading()
            if (large) Spacer(Modifier.weight(1f)) else main(Modifier.weight(1f))
            trailing()
        }
    }
}

/** A frame around something that is no card of the design system. */
@Composable
internal fun Modifier.outlined(color: Color = RcTheme.colors.border): Modifier =
    background(RcTheme.colors.surface).border(RcStroke.hairline, color)

/** Marks a group that TalkBack reads as one. */
internal fun Modifier.readAsOne(): Modifier = semantics(mergeDescendants = true) { }

/** The blue of a hint on the board: its ring and its arrow. */
internal val HINT_BLUE = Color(0xE60369A1)

/**
 * A screen without the bars of the shell: a drill, a lesson. It has its own top bar, and [bottom] must keep clear of the
 * system's navigation (`insets = true`).
 */
@Composable
internal fun ImmersivePage(
    title: String,
    onBack: () -> Unit,
    trailing: @Composable RowScope.() -> Unit = {},
    bottom: (@Composable (LearnWindow) -> Unit)? = null,
    content: @Composable (LearnWindow) -> Unit,
) {
    Column(
        Modifier
            .fillMaxSize()
            .background(RcTheme.colors.bg)
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
            .statusBarsPadding(),
    ) {
        RcChromeFontScale { RcTopBar(title = title, leading = { RcBackButton(null, onBack) }, trailing = trailing) }
        LearnPage(Modifier.weight(1f), bottom = bottom, content = content)
    }
}
