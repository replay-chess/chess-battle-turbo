package tech.playchess.replaychess.core.board

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import tech.playchess.replaychess.core.board.render.BoardBitmaps
import tech.playchess.replaychess.core.board.render.PieceShade
import tech.playchess.replaychess.core.board.render.PieceSize
import tech.playchess.replaychess.core.chess.rules.Piece
import kotlin.math.roundToInt

/**
 * One piece without a board: captured pieces, side pickers, the promotion picker. Sharp at every size up to 512 pixels.
 *
 * @param description null: the text next to it already says it
 */
@Composable
fun RcPieceImage(piece: Piece, size: Dp, modifier: Modifier = Modifier, description: String? = null) {
    val resources = LocalResources.current
    val waits = LocalInspectionMode.current
    Spacer(
        modifier
            .then(
                if (description == null) {
                    Modifier
                } else {
                    Modifier.semantics {
                        contentDescription = description
                        role = Role.Image
                    }
                },
            )
            .size(size)
            .drawBehind {
                val pixels = PieceSize(size.toPx().roundToInt(), PieceShade.None, density)
                val pictures = if (waits) BoardBitmaps.piecesNow(resources, pixels) else BoardBitmaps.pieces(resources, pixels)
                pictures?.get(piece)?.let { drawImage(it.image, Offset.Zero) }
            },
    )
}
