package tech.playchess.replaychess.feature.play.support

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.coerceAtLeast
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import tech.playchess.replaychess.core.board.RcBoardPicture
import tech.playchess.replaychess.core.board.game.RcPlayer
import tech.playchess.replaychess.core.board.game.RcPlayerBarSkeleton
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.data.model.HubRating
import tech.playchess.replaychess.core.data.model.MeUser
import tech.playchess.replaychess.core.designsystem.component.RcAvatarStyle
import tech.playchess.replaychess.core.designsystem.component.RcBackButton
import tech.playchess.replaychess.core.designsystem.component.RcBottomActions
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcSkeleton
import tech.playchess.replaychess.core.designsystem.component.RcSkeletonRegion
import tech.playchess.replaychess.core.designsystem.component.RcTopBar
import tech.playchess.replaychess.core.designsystem.component.rcEdges
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

/** A screen that draws its own bar: the queue, an invitation, a shared position. The strip of the status bar stays empty. */
@Composable
internal fun OwnBarScreen(
    title: String?,
    back: String?,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    actions: @Composable RowScope.() -> Unit = {},
    content: @Composable () -> Unit,
) {
    val sides = WindowInsets.navigationBars.union(WindowInsets.displayCutout).only(WindowInsetsSides.Horizontal)
    Column(modifier.fillMaxSize().background(RcTheme.colors.bg).statusBarsPadding().windowInsetsPadding(sides)) {
        RcTopBar(title = title, leading = { RcBackButton(back, onBack) }, trailing = actions)
        Box(Modifier.weight(1f).fillMaxWidth()) { content() }
    }
}

/** How the room is divided on a phone. */
internal sealed interface BoardRoom {
    /** As large as it goes while the words keep a readable part. */
    data object Large : BoardRoom

    /** The words matter more: a part of the height. */
    data class Part(val share: Float) : BoardRoom
}

/** Where the board stands beside its words: a tablet, or a phone on its side. */
internal val DpSize.isWide: Boolean get() = width >= 640.dp && width > height

/** The panel beside a board. */
internal fun panelWidth(width: Dp): Dp = (width * 0.36f).coerceIn(300.dp, 400.dp)

private fun Dp.coerceIn(least: Dp, most: Dp): Dp = min(coerceAtLeast(least), most)

/**
 * A board between two players, the words under it and the buttons at the bottom: queue, invitation, shared position, start of a
 * legend practice game. In a wide window the words stand beside the board.
 *
 * @param label of the board, for TalkBack
 * @param footer null: no buttons
 */
@Composable
internal fun PlayStage(
    board: BoardModel,
    label: String,
    top: @Composable (compact: Boolean) -> Unit,
    bottom: @Composable (compact: Boolean) -> Unit,
    modifier: Modifier = Modifier,
    room: BoardRoom = BoardRoom.Large,
    footer: (@Composable ColumnScope.() -> Unit)? = null,
    details: @Composable ColumnScope.() -> Unit,
) {
    val stage = @Composable { side: Dp, compact: Boolean, place: Modifier ->
        Column(place, horizontalAlignment = Alignment.CenterHorizontally) {
            top(compact)
            RcBoardPicture(board, label, Modifier.size(side).alpha(if (board.isDimmed) DIMMED else 1f), BoardLook.Live)
            bottom(compact)
        }
    }
    val largeText = isLargeText()
    BoxWithConstraints(modifier.fillMaxSize().background(RcTheme.colors.bg)) {
        val size = DpSize(maxWidth, maxHeight)
        val compact = size.height < RcSize.compactStageHeight
        val bars = (if (compact) RcSize.playerBarCompact else RcSize.playerBar) * 2
        val column = min(size.width, COLUMN_MAX)
        when {
            size.isWide -> Wide(size, compact, bars, stage, footer, details)

            // Very large text needs the whole height: everything scrolls, the buttons stay.
            largeText -> Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
                Column(
                    Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    stage(min(column, size.height * 0.36f).coerceAtLeast(RcSize.minBoard), false, Modifier.width(column))
                    RcDivider()
                    Details(column, footer == null, details)
                }
                if (footer != null) Footer(column, footer)
            }

            else -> Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
                val free = size.height - bars
                val side = when (room) {
                    BoardRoom.Large -> min(column, free - WORDS_MIN)
                    is BoardRoom.Part -> min(column, free * room.share)
                }
                stage(side.coerceAtLeast(RcSize.minBoard), compact, Modifier.width(column))
                RcDivider()
                Column(
                    Modifier.weight(1f).fillMaxWidth().background(RcTheme.colors.surface).verticalScroll(rememberScrollState()),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) { Details(column, footer == null, details) }
                if (footer != null) Footer(column, footer, Modifier.background(RcTheme.colors.surface))
            }
        }
    }
}

/** The least height of the words and the buttons under a large board. */
private val WORDS_MIN = 300.dp
private val COLUMN_MAX = 560.dp
private const val DIMMED = 0.45f

@Composable
private fun Details(width: Dp, isLast: Boolean, content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier
        .width(width)
        .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s12)
        .then(if (isLast) Modifier.navigationBarsPadding() else Modifier),
    content = content,
)

@Composable
private fun Footer(width: Dp, content: @Composable ColumnScope.() -> Unit, modifier: Modifier = Modifier) =
    RcBottomActions(modifier, maxWidth = width, content = content)

@Composable
private fun Wide(
    size: DpSize,
    compact: Boolean,
    bars: Dp,
    stage: @Composable (Dp, Boolean, Modifier) -> Unit,
    footer: (@Composable ColumnScope.() -> Unit)?,
    details: @Composable ColumnScope.() -> Unit,
) {
    val gap = if (compact) RcSpacing.s8 else RcSpacing.s16
    val panel = panelWidth(size.width)
    BoxWithConstraints(Modifier.fillMaxSize().navigationBarsPadding().padding(gap)) {
        val side = min(min(maxWidth - panel - gap * 2, maxHeight - bars), RcSize.maxBoardPlay).coerceAtLeast(0.dp)
        Row(Modifier.fillMaxSize(), Arrangement.spacedBy(gap)) {
            Box(Modifier.weight(1f).fillMaxHeight(), Alignment.TopCenter) { stage(side, compact, Modifier.width(side)) }
            Column(
                Modifier
                    .width(panel)
                    .fillMaxHeight()
                    .background(RcTheme.colors.surface)
                    .border(RcStroke.hairline, RcTheme.colors.border),
            ) {
                Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(RcSpacing.cardPadding), content = details)
                if (footer != null) PanelFooter(footer)
            }
        }
    }
}

/** The buttons at the bottom of a panel that is not at the edge of the window. */
@Composable
internal fun PanelFooter(content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier
        .fillMaxWidth()
        .rcEdges(RcTheme.colors.border, top = true)
        .padding(horizontal = RcSpacing.screenMargin, vertical = RcSpacing.s8),
    Arrangement.spacedBy(RcSpacing.s8),
    Alignment.CenterHorizontally,
    content,
)

/** The signed-in person on their own side of the board. */
@Composable
internal fun ownPlayer(user: MeUser?, rating: HubRating? = null): RcPlayer {
    if (user == null) return RcPlayer("You", style = RcAvatarStyle.Neutral)
    return RcPlayer(
        user.name.ifEmpty { "You" },
        rating = rating?.shown,
        picture = rememberPicture(user.avatarUrl),
        seed = user.ref,
        style = RcAvatarStyle.Neutral,
    )
}

/** The stage while its board is on its way. [share]: of the height, for the board. */
@Composable
internal fun StageSkeleton(modifier: Modifier = Modifier, share: Float = 0.5f) = RcSkeletonRegion(modifier.fillMaxSize()) {
    BoxWithConstraints(Modifier.fillMaxSize(), Alignment.TopCenter) {
        val side = min(min(maxWidth, maxHeight * share), RcSize.maxBoardPlay)
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(RcSpacing.s12)) {
            Column(Modifier.width(side)) {
                RcPlayerBarSkeleton()
                RcSkeleton(Modifier.size(side))
                RcPlayerBarSkeleton()
            }
            Column(
                Modifier.widthIn(max = COLUMN_MAX).fillMaxWidth().padding(horizontal = RcSpacing.screenMargin),
                Arrangement.spacedBy(RcSpacing.s12),
            ) {
                RcSkeleton(Modifier.size(160.dp, RcSpacing.s12))
                RcSkeleton(Modifier.size(240.dp, RcSpacing.s24))
                RcSkeleton(Modifier.fillMaxWidth().height(RcSize.touchTarget))
            }
        }
    }
}
