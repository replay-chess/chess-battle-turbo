package tech.playchess.replaychess.core.board

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import tech.playchess.replaychess.core.board.input.BoardController
import tech.playchess.replaychess.core.board.model.cell
import tech.playchess.replaychess.core.chess.rules.Piece
import tech.playchess.replaychess.core.chess.rules.PieceKind
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.designsystem.component.RcDivider
import tech.playchess.replaychess.core.designsystem.component.RcIconImage
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcShadow
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcIcon
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcShadows
import tech.playchess.replaychess.core.designsystem.generated.RcSize
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.theme.RcTheme

private val Choices = listOf(PieceKind.QUEEN, PieceKind.ROOK, PieceKind.BISHOP, PieceKind.KNIGHT)

/**
 * Queen, rook, bishop, knight and Cancel in a column on the file of the pawn, from the edge towards the middle. The finger
 * that opened it does not count: a choice needs a press of its own.
 */
@Composable
internal fun BoxScope.PromotionPicker(promotion: BoardController.Promotion, orientation: Side, controller: BoardController) {
    val (col, row) = promotion.to.cell(orientation)
    val opensUp = row > 0
    val square = with(LocalDensity.current) { controller.side.toDp() }
    // Never smaller than a finger, also on the smallest board.
    val side = maxOf(square, RcSize.touchTarget)
    val reduceMotion = RcTheme.reduceMotion
    val opening = remember(promotion) { Animatable(0f) }
    val first = remember { FocusRequester() }
    LaunchedEffect(promotion) {
        first.requestFocus()
        opening.animateTo(1f, RcMotion.promotionPicker.spec(reduceMotion))
    }
    BackHandler(onBack = controller::cancelPromotion)
    Spacer(
        Modifier
            .matchParentSize()
            .drawBehind { drawRect(RcBoardTokens.promotionBackdrop.light, alpha = opening.value) }
            .pointerInput(controller) { detectTapGestures { controller.cancelPromotion() } }
            .clearAndSetSemantics { },
    )
    Column(
        Modifier
            .align(if (opensUp) Alignment.BottomStart else Alignment.TopStart)
            .offset {
                val board = controller.side * 8
                val width = side.roundToPx()
                IntOffset(((col + 0.5f) * controller.side - width / 2f).toInt().coerceIn(0, (board - width).coerceAtLeast(0)), 0)
            }
            .graphicsLayer {
                val scale = RcMotion.promotionPicker.fromScale
                if (!reduceMotion) {
                    scaleX = scale + (1 - scale) * opening.value
                    scaleY = scaleX
                }
                alpha = opening.value
                transformOrigin = TransformOrigin(0.5f, if (opensUp) 1f else 0f)
            }
            .rcShadow(RcShadows.promotion)
            .background(RcTheme.colors.surface)
            .width(side)
            .semantics {
                paneTitle = "Choose a promotion piece"
                isTraversalGroup = true
            },
    ) {
        if (opensUp) CancelRow(side, controller::cancelPromotion)
        (if (opensUp) Choices.asReversed() else Choices).forEach { kind ->
            Box {
                Choice(
                    piece = Piece(promotion.side, kind),
                    side = side,
                    modifier = if (kind == PieceKind.QUEEN) Modifier.focusRequester(first) else Modifier,
                    onClick = { controller.promote(kind) },
                )
                if (kind != PieceKind.QUEEN || !opensUp) RcDivider(Modifier.align(if (opensUp) Alignment.TopStart else Alignment.BottomStart))
            }
        }
        if (!opensUp) CancelRow(side, controller::cancelPromotion)
    }
}

@Composable
private fun Choice(piece: Piece, side: Dp, modifier: Modifier, onClick: () -> Unit) {
    val isDefault = piece.kind == PieceKind.QUEEN
    Box(
        modifier
            .size(side)
            .testTag("promote-${piece.kind.label}")
            .pickerRow(onClick, "Promote to ${piece.kind.label}")
            .then(if (isDefault) Modifier.border(RcStroke.rule, RcTheme.colors.accent, RectangleShape) else Modifier),
        contentAlignment = Alignment.Center,
    ) {
        RcPieceImage(piece, side * RcBoardTokens.promotionPieceScale)
    }
}

@Composable
private fun Modifier.pickerRow(onClick: () -> Unit, label: String): Modifier {
    val source = remember { MutableInteractionSource() }
    val isPressed by source.collectIsPressedAsState()
    val isFocused by source.collectIsFocusedAsState()
    val fill = when {
        isPressed -> RcTheme.colors.fill
        isFocused -> RcTheme.colors.surfaceElevated
        else -> Color.Transparent
    }
    return background(fill)
        .clickable(source, indication = null, role = Role.Button, onClick = onClick)
        .semantics { contentDescription = label }
}

@Composable
private fun CancelRow(width: Dp, onClick: () -> Unit) {
    Column(
        Modifier
            .width(width)
            .height(RcBoardTokens.promotionCancel.dp)
            .testTag("promote-cancel")
            .pickerRow(onClick, "Cancel"),
        verticalArrangement = Arrangement.spacedBy(RcSpacing.s2, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        RcIconImage(RcIcon.Close, size = RcSize.iconControl, tint = RcTheme.colors.textSoft)
        RcText("Cancel", RcTextRole.TabLabel, color = RcTheme.colors.textSoft, softWrap = false)
    }
}
