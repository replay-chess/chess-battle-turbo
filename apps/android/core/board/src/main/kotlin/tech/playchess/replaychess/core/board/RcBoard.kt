package tech.playchess.replaychess.core.board

import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.systemGestureExclusion
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.CollectionItemInfo
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collectionInfo
import androidx.compose.ui.semantics.collectionItemInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import tech.playchess.replaychess.core.board.input.BoardController
import tech.playchess.replaychess.core.board.input.boardGestures
import tech.playchess.replaychess.core.board.model.BoardBadge
import tech.playchess.replaychess.core.board.model.BoardEvent
import tech.playchess.replaychess.core.board.model.BoardInput
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.board.model.BoardStyle
import tech.playchess.replaychess.core.board.model.LocalBoardStyle
import tech.playchess.replaychess.core.board.model.badgeOrigin
import tech.playchess.replaychess.core.board.model.isDrawablePlacement
import tech.playchess.replaychess.core.board.model.squareAt
import tech.playchess.replaychess.core.board.render.BoardBitmaps
import tech.playchess.replaychess.core.board.render.BoardPalette
import tech.playchess.replaychess.core.board.render.BoardPen
import tech.playchess.replaychess.core.board.render.PieceStage.Companion.seenFrom
import tech.playchess.replaychess.core.chess.rules.Piece
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.designsystem.component.RcEndBadgeView
import tech.playchess.replaychess.core.designsystem.component.RcGradeBadge
import tech.playchess.replaychess.core.designsystem.component.RcText
import tech.playchess.replaychess.core.designsystem.component.rcShadow
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcShadows
import tech.playchess.replaychess.core.designsystem.generated.RcSpacing
import tech.playchess.replaychess.core.designsystem.generated.RcTextRole
import tech.playchess.replaychess.core.designsystem.haptic.rcHaptics
import tech.playchess.replaychess.core.designsystem.theme.RcTheme
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * The chess board. It shows a [BoardModel] and reports what the person does; the feature decides what happens next.
 *
 *     RcBoard(model) { event ->
 *         if (event is BoardEvent.Move) game.play(event.move)
 *     }
 *
 * It is always square and takes the room it is given (up to 760 in play and 600 in review on a tablet, set by the screen).
 * Colours and habits come from [LocalBoardStyle], haptics go to `LocalRcHaptics`.
 *
 * @param label what TalkBack says for the whole board; null makes "Board. You are White." or "Board. You are watching."
 * @param announcement spoken when it changes: the opponent's move, "Knight to f6, check"
 */
@Composable
fun RcBoard(
    model: BoardModel,
    modifier: Modifier = Modifier,
    look: BoardLook = BoardLook.Live,
    label: String? = null,
    announcement: String? = null,
    onEvent: (BoardEvent) -> Unit = {},
) {
    if (!isDrawablePlacement(model.fen)) {
        BoardUnavailable(modifier)
        return
    }
    val scope = rememberCoroutineScope()
    val controller = remember(scope) { BoardController(scope) }
    RcBoard(controller, model, modifier, look, label, announcement, onEvent)
}

/** With a [controller] of the caller: the gallery shows the states between two touches with it. */
@Composable
internal fun RcBoard(
    controller: BoardController,
    model: BoardModel,
    modifier: Modifier = Modifier,
    look: BoardLook = BoardLook.Live,
    label: String? = null,
    announcement: String? = null,
    onEvent: (BoardEvent) -> Unit = {},
) {
    val style = LocalBoardStyle.current
    val haptics = rcHaptics()
    val reduceMotion = RcTheme.reduceMotion
    SideEffect {
        controller.onEvent = onEvent
        controller.onHaptic = haptics::perform
        controller.update(model, style, reduceMotion)
    }
    val margin = if (look != BoardLook.Mini && style.coordinates == BoardStyle.Coordinates.Outside) RcBoardTokens.coordinateOutsideMargin.dp else 0.dp
    val isTouched = model.input != BoardInput.None
    val inputMode = LocalInputModeManager.current
    Layout(
        // A piece in the hand flies over the player bars.
        modifier = modifier.zIndex(if (controller.hand == null) 0f else 1f),
        content = {
            Box(
                Modifier
                    .testTag(BoardTags.BOARD)
                    .semantics {
                        contentDescription = label ?: boardLabel(model)
                        isTraversalGroup = true
                        collectionInfo = CollectionInfo(8, 8)
                    }
                    .then(if (look == BoardLook.Live) Modifier.rcShadow(RcShadows.board) else Modifier)
                    .then(if (isTouched) Modifier.keepsEdges() else Modifier)
                    .onFocusChanged {
                        if (!it.isFocused) controller.hideFocus() else if (inputMode.inputMode == InputMode.Keyboard) controller.moveFocus(0, 0)
                    }
                    .onKeyEvent { controller.onKey(it) }
                    .focusable(isTouched)
                    .pointerInput(controller) { boardGestures(controller) },
            ) {
                BoardLayers(controller, model, look, style)
                SquareElements(controller)
                if (announcement != null) Announcement(announcement)
                controller.promotion?.let { PromotionPicker(it, model.orientation, controller) }
            }
        },
    ) { measurables, constraints ->
        val room = when {
            constraints.hasBoundedWidth && constraints.hasBoundedHeight -> min(constraints.maxWidth, constraints.maxHeight)
            constraints.hasBoundedWidth -> constraints.maxWidth
            constraints.hasBoundedHeight -> constraints.maxHeight
            else -> constraints.constrainWidth(RcBoardTokens.miniMax.dp.roundToPx())
        }
        val side = RcBoardTokens.squareSidePx((room - 2 * margin.roundToPx()).toFloat()).toInt().coerceAtLeast(1)
        controller.side = side
        val board = measurables.first().measure(Constraints.fixed(side * 8, side * 8))
        val width = constraints.constrainWidth(room)
        val height = constraints.constrainHeight(room)
        layout(width, height) { board.place((width - board.width) / 2, (height - board.height) / 2) }
    }
}

/** Android gives an app 200 dp of each edge without the Back gesture: the rows next to the player. */
private fun Modifier.keepsEdges(): Modifier = systemGestureExclusion { board ->
    val size = board.size
    Rect(0f, size.height * 0.45f, size.width.toFloat(), size.height.toFloat())
}

private fun boardLabel(model: BoardModel): String = when (val input = model.input) {
    is BoardInput.Move -> "Board. You are ${input.side.label}."
    is BoardInput.Premove -> "Board. You are ${input.side.label}."
    is BoardInput.Locked -> "Board. You are ${model.orientation.label}. Moves are locked."
    BoardInput.None -> "Board. You are watching."
}

@Composable
internal fun rememberPen(look: BoardLook, style: BoardStyle, orientation: () -> Side, side: () -> Int): State<BoardPen?> {
    val isDark = RcTheme.colors.isDark
    val palette = remember(look, style, isDark) { BoardPalette.of(look, style, isDark) }
    val density = LocalDensity.current
    val resources = LocalResources.current
    val waits = LocalInspectionMode.current
    return remember(palette, density, resources, waits) {
        derivedStateOf { side().takeIf { it > 0 }?.let { BoardPen(palette, orientation(), it, density, resources, waits) } }
    }
}

/**
 * Makes the pieces of a board of this size while the game is still on its way, so that the board is not empty at first. For the
 * screen's loading state; it shows nothing.
 */
@Composable
fun RcBoardWarmUp(size: Dp) {
    val style = LocalBoardStyle.current
    val isDark = RcTheme.colors.isDark
    val density = LocalDensity.current
    val resources = LocalResources.current
    if (LocalInspectionMode.current) return
    LaunchedEffect(size, style, isDark, density) {
        val side = with(density) { RcBoardTokens.squareSidePx(size.toPx()) }.toInt().coerceAtLeast(1)
        val palette = BoardPalette.of(BoardLook.Live, style, isDark)
        BoardBitmaps.prepare(resources, BoardPen(palette, Side.WHITE, side, density, resources, waitsForPieces = false).standing)
    }
}

/** What is drawn, each part in a layer of its own: a frame of a slide draws the pieces again and nothing else. */
@Composable
private fun BoxScope.BoardLayers(controller: BoardController, model: BoardModel, look: BoardLook, style: BoardStyle) {
    val pen by rememberPen(look, style, { controller.model.orientation }, { controller.side })
    val isTouched = model.input != BoardInput.None
    LaunchedEffect(isTouched) { if (isTouched) snapshotFlow { pen }.collect { it?.prepareHand() } }
    val measurer = rememberTextMeasurer(cacheSize = 32)
    val colors = RcTheme.colors
    val coordinates by remember(look, style, colors) { derivedStateOf { pen?.coordinates(measurer, look, style.coordinates, colors.textSoft) } }
    val arrows by remember {
        derivedStateOf {
            val drawn = controller.model.arrows + controller.drawnArrows + listOfNotNull(controller.preview)
            pen?.let { pen -> drawn.mapNotNull(pen::arrow) }.orEmpty()
        }
    }
    Layer {
        val now = pen ?: return@Layer
        drawRect(now.squares())
        if (look == BoardLook.Live) with(now) { border(RcBoardTokens.boardBorder.resolve(colors.isDark)) }
        coordinates?.invoke(this)
    }
    Layer { pen?.run { marks(controller, style.showsLastMove, style.showsLegalMoves) } }
    Layer {
        if (controller.hand != null) {
            drawCircle(RcBoardTokens.dropHalo.resolve(colors.isDark), controller.side * RcBoardTokens.dragHalo / 2, controller.finger)
        }
    }
    Layer {
        pen?.run {
            pieces(controller)
            controller.shaking?.let { if (controller.shakesStill) ring(it, colors.bad) }
        }
    }
    Layer {
        pen?.run {
            controller.model.ghosts.forEach { if (it.square in controller.coveredSquares) ghost(it) }
            arrows.forEach { arrow(it) }
        }
    }
    // A veil in the colour of the page looks like 90 % opacity, but leaves the piece in the hand alone.
    if (model.isDimmed) Layer { drawRect(colors.bg, alpha = BoardPen.LOCKED_VEIL) }
    Badges(model, controller.placement) { controller.side }
    Layer { pen?.run { controller.focus?.let { focus(it) } } }
    Layer {
        val hand = controller.hand ?: return@Layer
        pen?.run { pieceInHand(hand.piece, controller.handCentre, controller.handScale) }
    }
}

@Composable
private fun BoxScope.Layer(draw: DrawScope.() -> Unit) {
    Spacer(Modifier.matchParentSize().graphicsLayer().drawBehind(draw))
}

context(scope: DrawScope)
private fun BoardPen.marks(controller: BoardController, showsLastMove: Boolean, showsLegalMoves: Boolean) = scope.run {
    val model = controller.model
    val isDark = palette.isDark
    if (showsLastMove) model.lastMove?.let { lastMove(it.from, it.to) }
    (model.highlights + controller.drawnMarks).forEach { (square, highlight) -> fill(square, highlight.color.resolve(isDark)) }
    controller.selection?.square?.let {
        fill(it, palette.selection)
        palette.selectionRing?.let { color -> ring(it, color) }
    }
    model.premoves.flatMap { listOf(it.from, it.to) }.toSet().forEach { fill(it, RcBoardTokens.premove.resolve(isDark)) }
    model.check?.let { checkGlow(it, controller.checkGlow) }
    model.rings.forEach { (square, color) -> ring(square, color) }
    val confirming = controller.confirming
    confirming?.let { ring(it, RcBoardTokens.selectionRing.resolve(isDark)) }
    controller.over?.let { if (it != controller.hand?.from) ring(it, RcBoardTokens.dropTarget.resolve(isDark)) }
    if (showsLegalMoves) {
        for (square in controller.targets) {
            if (square == confirming) continue
            if (square in controller.placement) legalCapture(square) else legalDot(square)
        }
    }
}

context(scope: DrawScope)
private fun BoardPen.pieces(controller: BoardController) = scope.run {
    val stage = controller.stage
    val covered = controller.coveredSquares
    // Those that move lie on top, those that were taken at the bottom.
    for (sprite in stage.sprites.sortedBy { if (it.isGone) 0 else if (it.from == null && it.id != stage.landed?.id) 1 else 2 }) {
        if (sprite.id == stage.lifted || sprite.square in covered) continue
        val shift = if (controller.shaking == sprite.square && !controller.shakesStill) {
            controller.shakeShare * RcMotion.illegalShake.fromX.toPx()
        } else {
            0f
        }
        piece(stage.look(sprite), stage.place(sprite).seenFrom(orientation), stage.alpha(sprite), shift)
    }
}

@Composable
internal fun BoxScope.Badges(model: BoardModel, placement: Map<Square, Piece>, side: () -> Int) {
    val density = LocalDensity.current
    for ((square, badge) in model.badges) {
        key(square, badge) {
            val size = with(density) { (side() * RcBoardTokens.badge).roundToInt().toDp() }
            val place = Modifier.align(Alignment.TopStart).offset {
                val origin = badgeOrigin(square, model.orientation)
                IntOffset((origin.x * side()).roundToInt(), (origin.y * side()).roundToInt())
            }
            when (badge) {
                is BoardBadge.Grade -> RcGradeBadge(badge.grade, place, size, description = null)
                is BoardBadge.End -> RcEndBadgeView(badge.badge, placement[square]?.side != Side.BLACK, place, size, description = null)
            }
        }
    }
}

/** The 64 squares for TalkBack, Switch Access and tests. They ask the board each time and are composed only once. */
@Composable
private fun BoxScope.SquareElements(controller: BoardController) {
    Layout(
        modifier = Modifier.matchParentSize(),
        content = {
            repeat(64) { index ->
                Spacer(
                    Modifier.semantics {
                        val square = squareAt(index % 8, index / 8, controller.model.orientation) ?: return@semantics
                        testTag = BoardTags.square(square.name)
                        contentDescription = controller.label(square)
                        controller.value(square).takeIf { it.isNotEmpty() }?.let { stateDescription = it }
                        collectionItemInfo = CollectionItemInfo(index / 8, 1, index % 8, 1)
                        if (controller.promotion != null) hideFromAccessibility()
                        if (controller.model.input == BoardInput.None) return@semantics
                        role = Role.Button
                        onClick(label = if (square in controller.targets) "Move here" else null) {
                            controller.activate(square)
                            true
                        }
                        customActions = controller.movesOf(square).map { to ->
                            CustomAccessibilityAction("Move to $to") {
                                controller.playAction(square, to)
                                true
                            }
                        }
                    },
                )
            }
        },
    ) { measurables, constraints ->
        val side = constraints.maxWidth / 8
        val placeables = measurables.map { it.measure(Constraints.fixed(side, side)) }
        layout(constraints.maxWidth, constraints.maxHeight) {
            placeables.forEachIndexed { index, square -> square.place(index % 8 * side, index / 8 * side) }
        }
    }
}

@Composable
private fun Announcement(text: String) {
    Spacer(
        Modifier.size(1.dp).semantics {
            liveRegion = LiveRegionMode.Polite
            contentDescription = text
        },
    )
}

private fun BoardController.onKey(event: KeyEvent): Boolean {
    if (event.type != KeyEventType.KeyDown) return false
    return when (event.key) {
        Key.DirectionUp -> moveFocus(0, -1)
        Key.DirectionDown -> moveFocus(0, 1)
        Key.DirectionLeft -> moveFocus(-1, 0)
        Key.DirectionRight -> moveFocus(1, 0)
        Key.MoveHome -> moveFocus(-7, 0)
        Key.MoveEnd -> moveFocus(7, 0)
        Key.Enter, Key.NumPadEnter, Key.Spacebar, Key.DirectionCenter -> activateFocus()
        Key.Escape -> cancel()
        else -> false
    }
}

/** Where a board would be when the position cannot be read. */
@Composable
internal fun BoardUnavailable(modifier: Modifier = Modifier) {
    Box(modifier.aspectRatio(1f).background(RcTheme.colors.fill), contentAlignment = Alignment.Center) {
        RcText("Board unavailable", RcTextRole.Caption, Modifier.padding(RcSpacing.s4), color = RcTheme.colors.textSoft)
    }
}
