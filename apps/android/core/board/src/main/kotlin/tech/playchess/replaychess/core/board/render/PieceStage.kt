package tech.playchess.replaychess.core.board.render

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import tech.playchess.replaychess.core.board.model.BoardPoint
import tech.playchess.replaychess.core.board.model.PlacedPiece
import tech.playchess.replaychess.core.board.model.diffPieces
import tech.playchess.replaychess.core.board.model.placedPieces
import tech.playchess.replaychess.core.chess.rules.Piece
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.designsystem.generated.RcMotion
import tech.playchess.replaychess.core.designsystem.generated.RcMotionToken

/** A piece as it is drawn now. Places are in squares from the top left, seen from White's side. */
internal class Sprite(
    val id: String,
    val piece: Piece,
    val square: Square,
    /** Where it comes from. Null: it stands still. */
    val from: BoardPoint? = null,
    /** What it looks like until it arrives: the pawn of a promotion. */
    val before: Piece? = null,
    /** It was taken and fades out. */
    val isGone: Boolean = false,
)

/**
 * Moves the pieces from one position to the next. Only [clock] changes while they move, and only drawing reads it, so
 * nothing is composed or measured again for a frame. A new position in the middle of a slide starts where the pieces are.
 */
internal class PieceStage(private val scope: CoroutineScope) {
    var sprites by mutableStateOf(emptyList<Sprite>())
        private set

    /** Milliseconds since the pieces started to move. */
    private var clock by mutableFloatStateOf(0f)
    private var slide = RcMotion.pieceSlide
    private var running: Job? = null
    private var generation = 0
    private var shown: String? = null

    /** The piece that a finger holds: it is not on its square. */
    var lifted by mutableStateOf<String?>(null)

    /** A piece the person put on a square before the position says so. */
    var landed by mutableStateOf<Landed?>(null)
        private set

    data class Landed(val id: String, val square: Square)

    val isSliding: Boolean get() = running?.isActive == true

    fun spriteOn(square: Square): Sprite? = sprites.firstOrNull { it.square == square && !it.isGone }

    /** Where the piece is now. */
    fun place(sprite: Sprite): BoardPoint {
        landed?.let { if (it.id == sprite.id) return it.square.point() }
        val end = sprite.square.point()
        val start = sprite.from ?: return end
        if (sprite.isGone) return start
        val share = slide.easing.transform((clock / slide.durationMillis).coerceIn(0f, 1f))
        return BoardPoint(start.x + (end.x - start.x) * share, start.y + (end.y - start.y) * share)
    }

    /** What the piece looks like now. */
    fun look(sprite: Sprite): Piece = if (sprite.before != null && clock < slide.durationMillis) sprite.before else sprite.piece

    fun alpha(sprite: Sprite): Float {
        if (!sprite.isGone) return 1f
        val fade = RcMotion.captureFade
        return 1f - fade.easing.transform((clock / fade.durationMillis).coerceIn(0f, 1f))
    }

    /** Shows the position [fen]. [hint] is the move that led to it; without [slide] the pieces jump. */
    fun show(fen: String, hint: UciMove?, slide: RcMotionToken?) {
        val placement = fen.trim().substringBefore(' ')
        if (placement == shown) return
        val isFirst = shown == null
        shown = placement
        generation++
        if (isFirst || slide == null) {
            val pieces = if (isFirst) placedPieces(fen) else diff(fen, hint).pieces
            landed = null
            settle(pieces.map { Sprite(it.id, it.piece, it.square) })
            return
        }
        val places = sprites.filterNot { it.isGone }.associate { it.id to place(it) }
        val diff = diff(fen, hint)
        landed = null
        val next = diff.pieces.map { piece ->
            val start = places[piece.id]?.takeIf { it != piece.square.point() }
            Sprite(piece.id, piece.piece, piece.square, start, piece.fromPiece.takeIf { start != null })
        }
        val gone = diff.removed.map { Sprite(it.id, it.piece, it.square, it.square.point(), isGone = true) }
        run(next, gone, slide)
    }

    private fun diff(fen: String, hint: UciMove?) = diffPieces(
        before = sprites.filterNot { it.isGone }.map { PlacedPiece(it.id, it.piece, it.square) },
        fen = fen,
        move = hint?.let { it.from to it.to },
        generation = generation,
    )

    private fun run(pieces: List<Sprite>, gone: List<Sprite>, slide: RcMotionToken) {
        running?.cancel()
        clock = 0f
        this.slide = slide
        sprites = pieces + gone
        if (gone.isEmpty() && pieces.none { it.from != null }) return
        val length = maxOf(slide.durationMillis, if (gone.isEmpty()) 0 else RcMotion.captureFade.durationMillis)
        running = scope.launch {
            animate(0f, length.toFloat(), animationSpec = tween(length, easing = LinearEasing)) { value, _ -> clock = value }
            settle(pieces.map { Sprite(it.id, it.piece, it.square) })
        }
    }

    private fun settle(pieces: List<Sprite>) {
        running?.cancel()
        running = null
        clock = 0f
        sprites = pieces
    }

    /** Ends every slide at its end. */
    fun settle() = settle(sprites.filterNot { it.isGone }.map { Sprite(it.id, it.piece, it.square) })

    /** The finger let go over [square]: the piece waits there for the position to follow. */
    fun land(id: String, square: Square) {
        landed = Landed(id, square)
    }

    /** The piece [id] goes back to its square from where it is, or from [from]. */
    fun sendHome(id: String, from: BoardPoint?, slide: RcMotionToken?) {
        val start = from ?: landed?.takeIf { it.id == id }?.square?.point()
        landed = null
        if (slide == null || start == null) return
        val pieces = sprites.filterNot { it.isGone }.map { sprite ->
            val place = if (sprite.id == id) start else place(sprite)
            Sprite(sprite.id, sprite.piece, sprite.square, place.takeIf { it != sprite.square.point() })
        }
        run(pieces, emptyList(), slide)
    }

    companion object {
        /** The top left corner of a square, from White's side. */
        fun Square.point() = BoardPoint(file.toFloat(), (7 - rank).toFloat())

        /** The same place on the screen, for the side at the bottom; also the other way round. */
        fun BoardPoint.seenFrom(side: Side) = if (side == Side.WHITE) this else BoardPoint(7 - x, 7 - y)
    }
}
