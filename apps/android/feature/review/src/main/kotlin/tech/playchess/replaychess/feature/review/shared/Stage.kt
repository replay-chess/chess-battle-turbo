package tech.playchess.replaychess.feature.review.shared

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.math.abs

/**
 * How a screen with a board shares its room: on a phone the board takes the width and the panel the rest, in a wide window they
 * stand side by side.
 *
 * @param bars everything of fixed height above and below the board, without the panel
 * @param isExpanded the person pulled the panel up: the board gives way
 */
internal data class StageMetrics(val width: Dp, val height: Dp, val bars: Dp, val isExpanded: Boolean = false) {
    val isWide: Boolean get() = width >= WideFrom && width > height

    /** Little height: smaller bars, no long notes. */
    val isCompact: Boolean get() = height <= RcSize.compactStageHeight

    val board: Dp
        get() = when {
            isWide -> maxOf(RcSize.minBoard, minOf(height - bars, width - PanelWidth, RcSize.maxBoardReview))
            isExpanded -> minOf(RcSize.minBoard, width)
            else -> minOf(width, RcSize.maxBoardReview, maxOf(RcSize.minBoard, height - bars - PanelMin))
        }

    /** The grabber does something only when the board can get much smaller. */
    val canExpand: Boolean get() = !isWide && copy(isExpanded = false).board > RcSize.minBoard + 40.dp

    companion object {
        val PanelMin = 148.dp
        val PanelWidth = 420.dp
        private val WideFrom = 700.dp
    }
}

/**
 * The panel under or beside a board: a grabber that gives the text more room, then what scrolls.
 *
 * @param place another one scrolls back to the top: the next moment, another tab
 */
@Composable
internal fun StagePanel(
    isExpanded: Boolean,
    canExpand: Boolean,
    onExpand: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    place: Any? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(modifier.fillMaxWidth().background(RcTheme.colors.surface).rcEdges(RcTheme.colors.border, top = true)) {
        if (canExpand) Grabber(isExpanded, onExpand)
        key(place) {
            Column(
                Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = RcSpacing.sheetPadding)
                    .padding(top = if (canExpand) 0.dp else RcSpacing.s12, bottom = RcSpacing.s12),
                verticalArrangement = Arrangement.spacedBy(RcSpacing.sheetGap),
                content = content,
            )
        }
    }
}

@Composable
private fun Grabber(isExpanded: Boolean, onExpand: (Boolean) -> Unit) {
    var pulled by remember { mutableFloatStateOf(0f) }
    val far = with(LocalDensity.current) { 24.dp.toPx() }
    Box(
        Modifier
            .fillMaxWidth()
            .height(22.dp)
            .draggable(
                rememberDraggableState { pulled += it },
                Orientation.Vertical,
                onDragStarted = { pulled = 0f },
                onDragStopped = { if (abs(pulled) > far) onExpand(pulled < 0) },
            )
            .clickable(role = Role.Button) { onExpand(!isExpanded) }
            .semantics { contentDescription = if (isExpanded) "Larger board" else "More room for the text" },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(RcSize.grabberWidth, RcSize.grabberHeight).background(RcTheme.colors.borderStrong, CircleShape))
    }
}

/**
 * A board, what stands around it, and the panel with the words: under each other on a phone, side by side in a wide window.
 *
 * @param top the player at the top, beside the evaluation
 * @param bottom the other player. A phone has no room for this one in a review
 * @param strip the moves in one line, or null
 * @param place another one scrolls the panel back to its top
 * @param isPlayed a game that goes on: both players stand at the board on a phone too
 */
@Composable
internal fun BoardStage(
    top: @Composable (StageMetrics, Modifier) -> Unit,
    board: @Composable (Dp) -> Unit,
    bottom: @Composable (StageMetrics, Modifier) -> Unit,
    strip: (@Composable () -> Unit)?,
    footer: @Composable () -> Unit,
    place: Any? = null,
    stripHeight: Dp = RcSize.rowMove,
    footerHeight: Dp = RcSize.reviewBar,
    isPlayed: Boolean = false,
    panel: @Composable ColumnScope.(StageMetrics) -> Unit,
) = BoxWithConstraints(Modifier.fillMaxSize()) {
    // Large words need the room more than the board does; the grabber gives the board its size back.
    val isLarge = isLargeText()
    var isExpanded by rememberSaveable { mutableStateOf(isLarge) }
    val navigationBar = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val size = StageMetrics(maxWidth, maxHeight - navigationBar, 0.dp, isExpanded)
    val player = if (size.isCompact) RcSize.playerBarCompact else RcSize.playerBar
    val bars = when {
        size.isWide -> player * 2 + RcSpacing.s24
        else -> player * (if (isPlayed) 2 else 1) + (if (strip != null) stripHeight else 0.dp) + footerHeight
    }
    val metrics = size.copy(bars = bars)
    val words = @Composable { modifier: Modifier ->
        StagePanel(isExpanded, metrics.canExpand, { isExpanded = it }, modifier, place) { panel(metrics) }
    }
    if (metrics.isWide) {
        Row {
            Column(Modifier.weight(1f).padding(vertical = RcSpacing.s12), horizontalAlignment = Alignment.CenterHorizontally) {
                top(metrics, Modifier.width(metrics.board))
                board(metrics.board)
                bottom(metrics, Modifier.width(metrics.board))
            }
            Column(Modifier.width(StageMetrics.PanelWidth).fillMaxHeight().rcEdges(RcTheme.colors.border, left = true)) {
                strip?.invoke()
                words(Modifier.weight(1f))
                footer()
            }
        }
    } else {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            top(metrics, Modifier)
            board(metrics.board)
            if (isPlayed) bottom(metrics, Modifier)
            strip?.invoke()
            words(Modifier.weight(1f))
            footer()
        }
    }
}

/** What stands side by side gets a line each from this font scale on, and a board gives way to the words. */
@Composable
internal fun isLargeText(): Boolean = LocalDensity.current.fontScale >= 1.4f

/** A swipe over the board goes one move on (1) or back (-1). */
@Composable
internal fun Modifier.swipeSteps(onStep: (Int) -> Unit): Modifier {
    val step by rememberUpdatedState(onStep)
    val far = with(LocalDensity.current) { SwipeDistance.toPx() }
    return pointerInput(far) {
        var moved = 0f
        detectHorizontalDragGestures(
            onDragStart = { moved = 0f },
            onDragEnd = { if (moved < -far) step(1) else if (moved > far) step(-1) },
        ) { _, by -> moved += by }
    }
}

private val SwipeDistance = 24.dp

/** A page of text in the place of the board: loading failed, nothing found, members only. */
@Composable
internal fun StagePage(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) = Column(
    modifier.fillMaxSize().verticalScroll(rememberScrollState()),
    horizontalAlignment = Alignment.CenterHorizontally,
    content = content,
)
