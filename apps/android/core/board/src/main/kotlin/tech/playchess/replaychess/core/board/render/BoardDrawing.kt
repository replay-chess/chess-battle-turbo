package tech.playchess.replaychess.core.board.render

import android.content.res.Resources
import android.graphics.Paint
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageShader
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.PathOperation
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.asAndroidPath
import androidx.compose.ui.graphics.asComposePath
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import tech.playchess.replaychess.core.board.model.BoardArrow
import tech.playchess.replaychess.core.board.model.BoardGhost
import tech.playchess.replaychess.core.board.model.BoardLook
import tech.playchess.replaychess.core.board.model.BoardModel
import tech.playchess.replaychess.core.board.model.BoardPoint
import tech.playchess.replaychess.core.board.model.BoardStyle
import tech.playchess.replaychess.core.board.model.arrowShape
import tech.playchess.replaychess.core.board.model.cell
import tech.playchess.replaychess.core.board.model.squareAt
import tech.playchess.replaychess.core.board.render.PieceStage.Companion.point
import tech.playchess.replaychess.core.board.render.PieceStage.Companion.seenFrom
import tech.playchess.replaychess.core.chess.rules.Piece
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import tech.playchess.replaychess.core.designsystem.generated.RcMono
import tech.playchess.replaychess.core.designsystem.generated.RcOpacity
import tech.playchess.replaychess.core.designsystem.generated.RcStroke
import kotlin.math.roundToInt
import kotlin.math.sqrt

/** One board of one size, drawn with the origin at its top left corner. [side]: of a square, in whole pixels. */
internal class BoardPen(
    val palette: BoardPalette,
    val orientation: Side,
    val side: Int,
    val density: Density,
    private val resources: Resources,
    /** Previews and screenshot tests: the first frame already has its pieces. */
    private val waitsForPieces: Boolean,
) {
    private val width = side * 8

    fun corner(square: Square): Offset {
        val (col, row) = square.cell(orientation)
        return Offset((col * side).toFloat(), (row * side).toFloat())
    }

    private val squareSize = Size(side.toFloat(), side.toFloat())

    private fun px(dp: Float): Float = with(density) { dp * this.density }

    /** A line of whole pixels: sharp on both sides. */
    private fun line(dp: Float): Float = px(dp).roundToInt().coerceAtLeast(1).toFloat()

    fun squares(): Brush =
        ShaderBrush(ImageShader(BoardBitmaps.squares(palette, side, density.density), TileMode.Repeated, TileMode.Repeated))

    fun DrawScope.border(color: Color) {
        val line = line(RcStroke.hairline.value)
        drawRect(color, Offset(line / 2, line / 2), Size(size.width - line, size.height - line), style = Stroke(line))
    }

    fun DrawScope.fill(square: Square, color: Color) = drawRect(color, corner(square), squareSize)

    fun DrawScope.lastMove(from: Square, to: Square) {
        for (square in setOf(from, to)) fill(square, if (square.isLight) palette.lastMoveOnLight else palette.lastMoveOnDark)
    }

    fun DrawScope.ring(square: Square, color: Color, width: Float = line(RcBoardTokens.ring), inset: Float = 0f) {
        val far = inset + width / 2
        drawRect(color, corner(square) + Offset(far, far), Size(side - 2 * far, side - 2 * far), style = Stroke(width))
    }

    fun DrawScope.focus(square: Square) {
        val line = line(RcBoardTokens.focusRing)
        ring(square, RcBoardTokens.focusOuter.resolve(palette.isDark), line)
        ring(square, RcBoardTokens.focusInner.resolve(palette.isDark), line, inset = line)
    }

    fun DrawScope.checkGlow(square: Square, alpha: Float) {
        val corner = corner(square)
        val glow = Brush.radialGradient(
            colorStops = RcBoardTokens.checkGlow.toTypedArray(),
            center = corner + Offset(side / 2f, side / 2f),
            radius = side / 2f * sqrt(2f),
        )
        drawRect(glow, corner, squareSize, alpha)
    }

    fun DrawScope.legalDot(square: Square) {
        // As even or odd as the square, so that the dot stands exactly in its middle.
        var dot = px(RcBoardTokens.legalDot.of(width / density)).roundToInt()
        if (dot % 2 != side % 2) dot++
        val color = if (square.isLight) RcBoardTokens.legalDotOnLight else RcBoardTokens.legalDotOnDark
        drawCircle(color.resolve(palette.isDark), dot / 2f, corner(square) + Offset(side / 2f, side / 2f))
    }

    private val captureCorners: Path by lazy(LazyThreadSafetyMode.NONE) {
        val leg = side * RcBoardTokens.captureCorner
        val far = side.toFloat()
        Path().apply {
            for ((x, y) in listOf(0f to 0f, far to 0f, 0f to far, far to far)) {
                moveTo(x, y)
                lineTo(if (x == 0f) leg else far - leg, y)
                lineTo(x, if (y == 0f) leg else far - leg)
                close()
            }
        }
    }

    fun DrawScope.legalCapture(square: Square) {
        val (x, y) = corner(square)
        drawContext.transform.translate(x, y)
        drawPath(captureCorners, RcBoardTokens.legalCapture.resolve(palette.isDark))
        drawContext.transform.translate(-x, -y)
    }

    // Pieces

    /** [zoom]: how much larger [picture] has to be drawn. Not 1 only while the right one is being made. */
    private class Drawn(val picture: PiecePicture, val zoom: Float)

    private var standIn: Pair<PieceSize, PiecePictures>? = null

    private fun drawn(size: PieceSize, piece: Piece): Drawn? {
        val pictures = if (waitsForPieces) BoardBitmaps.piecesNow(resources, size) else BoardBitmaps.pieces(resources, size)
        if (pictures != null) return Drawn(pictures[piece], 1f)
        val (other, nearest) = standIn ?: BoardBitmaps.standIn(size)?.also { standIn = it } ?: return null
        return Drawn(nearest[piece], size.canvas / other.canvas.toFloat())
    }

    /** [corner] of the piece itself, without its shadow. */
    private fun DrawScope.draw(drawn: Drawn, corner: Offset, alpha: Float = 1f) {
        val inset = drawn.picture.inset * drawn.zoom
        val place = corner - Offset(inset, inset)
        if (drawn.zoom == 1f) return drawImage(drawn.picture.image, place, alpha)
        val now = (drawn.picture.image.width * drawn.zoom).roundToInt()
        drawImage(
            image = drawn.picture.image,
            dstOffset = IntOffset(place.x.roundToInt(), place.y.roundToInt()),
            dstSize = IntSize(now, now),
            alpha = alpha,
            filterQuality = FilterQuality.Medium,
        )
    }

    /** Makes the larger pieces for the hand before the first one is picked up. */
    fun prepareHand() {
        if (!waitsForPieces) BoardBitmaps.prepare(resources, lifted)
    }

    val standing = PieceSize.of(side, palette.pieceScale, if (palette.pieceShadows) PieceShade.Standing else PieceShade.None, density.density)

    /** The piece in the hand has pictures of its own: larger ones, never stretched ones. */
    val lifted = PieceSize.of(
        side,
        palette.pieceScale * RcBoardTokens.dragScale,
        if (palette.pieceShadows) PieceShade.Lifted else PieceShade.None,
        density.density,
    )
    private val ghostly = PieceSize.of(side, RcBoardTokens.ghostScale, PieceShade.None, density.density)

    /** [place]: the top left corner of its square, in squares, as it is on the screen. */
    fun DrawScope.piece(piece: Piece, place: BoardPoint, alpha: Float = 1f, shiftX: Float = 0f) {
        val inset = (side - standing.canvas) / 2
        draw(drawn(standing, piece) ?: return, Offset(place.x * side + inset + shiftX, place.y * side + inset), alpha)
    }

    /** The piece above the finger. [centre] in pixels, [scale] 1: as large as it gets. */
    fun DrawScope.pieceInHand(piece: Piece, centre: Offset, scale: Float) {
        val drawn = drawn(lifted, piece) ?: return
        val width = drawn.picture.image.width
        val zoom = scale * drawn.zoom
        if (zoom == 1f) {
            drawImage(drawn.picture.image, Offset((centre.x - width / 2f).roundToInt().toFloat(), (centre.y - width / 2f).roundToInt().toFloat()))
            return
        }
        val now = (width * zoom).roundToInt()
        drawImage(
            image = drawn.picture.image,
            dstOffset = IntOffset((centre.x - now / 2f).roundToInt(), (centre.y - now / 2f).roundToInt()),
            dstSize = IntSize(now, now),
            filterQuality = FilterQuality.Medium,
        )
    }

    fun DrawScope.ghost(ghost: BoardGhost) {
        val corner = corner(ghost.square)
        drawn(ghostly, ghost.piece)?.let {
            val inset = (side - ghostly.canvas) / 2f
            draw(it, corner + Offset(inset, inset), RcBoardTokens.ghostOpacity)
        }
        val line = line(RcBoardTokens.ghostOutline)
        val inset = line(RcBoardTokens.ghostOutlineInset) + line / 2
        val length = side - 2 * inset
        // A whole number of dashes on each side, so that every corner is full.
        val period = length / (length / (line * 4)).roundToInt().coerceAtLeast(1)
        val frame = Path().apply {
            val from = corner + Offset(inset, inset)
            moveTo(from.x, from.y)
            lineTo(from.x + length, from.y)
            lineTo(from.x + length, from.y + length)
            lineTo(from.x, from.y + length)
            close()
        }
        drawPath(
            frame,
            RcBoardTokens.premoveOutline.resolve(palette.isDark),
            style = Stroke(line, pathEffect = PathEffect.dashPathEffect(floatArrayOf(period / 2, period / 2), period / 4)),
        )
    }

    // Arrows

    class ArrowPicture(val shaft: Path, val head: Path, val shaftColor: Color, val headColor: Color)

    fun arrow(arrow: BoardArrow): ArrowPicture? {
        val shape = arrowShape(arrow.from, arrow.to, orientation) ?: return null
        val zoom = width / RcBoardTokens.arrowSpace
        fun BoardPoint.scaled() = Offset(x * zoom, y * zoom)
        val head = Path().apply {
            listOf(shape.tip, shape.baseLeft, shape.baseRight).map { it.scaled() }.forEachIndexed { index, point ->
                if (index == 0) moveTo(point.x, point.y) else lineTo(point.x, point.y)
            }
            close()
        }
        val line = Path().apply {
            shape.shaft.map { it.scaled() }.forEachIndexed { index, point ->
                if (index == 0) moveTo(point.x, point.y) else lineTo(point.x, point.y)
            }
        }
        // The outline of the line without what lies under the head: both let the board through, and where they overlap
        // the arrow would be darker.
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = RcBoardTokens.arrowShaft * zoom
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        val outline = android.graphics.Path().also { paint.getFillPath(line.asAndroidPath(), it) }.asComposePath()
        val shaft = Path().apply { op(outline, head, PathOperation.Difference) }
        val isDark = palette.isDark
        val (shaftColor, headColor) = when (val color = arrow.paint) {
            BoardArrow.Paint.Standard -> RcBoardTokens.arrow.resolve(isDark) to RcBoardTokens.arrowHead.resolve(isDark)
            is BoardArrow.Paint.Line ->
                color.color.color.copy(alpha = RcBoardTokens.arrowShaftOpacity) to color.color.color.copy(alpha = RcBoardTokens.arrowHeadOpacity)
            is BoardArrow.Paint.Custom -> color.color.copy(alpha = CUSTOM_SHAFT) to color.color.copy(alpha = CUSTOM_HEAD)
        }
        return ArrowPicture(shaft, head, shaftColor, headColor)
    }

    fun DrawScope.arrow(picture: ArrowPicture) {
        drawPath(picture.shaft, picture.shaftColor)
        drawPath(picture.head, picture.headColor)
    }

    // Coordinates

    /** Sixteen letters and digits with their places. They follow the size of the board, not the text size of the system. */
    fun coordinates(measurer: TextMeasurer, look: BoardLook, where: BoardStyle.Coordinates, soft: Color): DrawScope.() -> Unit {
        if (look == BoardLook.Mini || where == BoardStyle.Coordinates.Off) return {}
        val size = px(RcBoardTokens.coordinateSize.of(width / density.density))
        val plain = Density(density.density, 1f)
        val style = with(plain) {
            TextStyle(
                fontFamily = RcMono,
                fontWeight = FontWeight.Medium,
                fontSize = size.toSp(),
                lineHeight = size.toSp(),
                lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None),
            )
        }
        val inset = width * RcBoardTokens.coordinateInset
        val letters = (0..7).flatMap { index ->
            val left = requireNotNull(squareAt(0, index, orientation))
            val bottom = requireNotNull(squareAt(index, 7, orientation))
            val rank = measurer.measure("${left.rank + 1}", style, density = plain)
            val file = measurer.measure("${bottom.fileLetter}", style, density = plain)
            if (where == BoardStyle.Coordinates.Outside) {
                val rankX = -size * (RcBoardTokens.coordinateOutsideRankEm - 1) - rank.size.width
                val fileY = width + size * (RcBoardTokens.coordinateOutsideFileEm - 1)
                listOf(
                    Triple(rank, Offset(rankX, (index + 0.5f) * side - rank.size.height / 2f), soft),
                    Triple(file, Offset((index + 0.5f) * side - file.size.width / 2f, fileY), soft),
                )
            } else {
                val end = Offset((index + 1) * side - inset - file.size.width, width - inset - file.size.height)
                listOf(
                    Triple(rank, Offset(inset, index * side + inset), coordinate(left)),
                    Triple(file, end, coordinate(bottom)),
                )
            }
        }
        return { letters.forEach { (letter, place, color) -> drawText(letter, color, place) } }
    }

    private fun coordinate(square: Square) = if (square.isLight) palette.coordinateOnLight else palette.coordinateOnDark

    companion object {
        /** An arrow in a colour of its own, as on the web. */
        private const val CUSTOM_SHAFT = 0.85f
        private const val CUSTOM_HEAD = 0.9f

        /** What makes the board [RcOpacity.boardLocked] of itself: a veil in the colour of the page. */
        const val LOCKED_VEIL = 1 - RcOpacity.boardLocked
    }
}

/** Everything of a board that does not move, in one go. */
context(scope: DrawScope)
internal fun BoardPen.still(
    model: BoardModel,
    placement: Map<Square, Piece>,
    style: BoardStyle,
    look: BoardLook,
    coordinates: (DrawScope.() -> Unit)?,
) = scope.run {
    val isDark = palette.isDark
    drawRect(squares())
    if (look == BoardLook.Live) border(RcBoardTokens.boardBorder.resolve(isDark))
    coordinates?.invoke(this)
    if (look != BoardLook.Live || style.showsLastMove) model.lastMove?.let { lastMove(it.from, it.to) }
    model.highlights.forEach { (square, highlight) -> fill(square, highlight.color.resolve(isDark)) }
    model.check?.let { checkGlow(it, 0.85f) }
    model.rings.forEach { (square, color) -> ring(square, color) }
    val covered = model.ghosts.map { it.square }
    placement.forEach { (square, piece) -> if (square !in covered) piece(piece, square.point().seenFrom(orientation)) }
    model.ghosts.forEach { ghost(it) }
    model.arrows.mapNotNull(::arrow).forEach { arrow(it) }
}
