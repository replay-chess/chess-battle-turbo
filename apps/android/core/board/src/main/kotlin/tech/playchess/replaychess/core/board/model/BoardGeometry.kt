package tech.playchess.replaychess.core.board.model

import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.designsystem.generated.RcBoardTokens
import kotlin.math.abs
import kotlin.math.hypot

/** Column and row of a square on the screen, from the top left, for the side at the bottom. */
data class Cell(val col: Int, val row: Int)

fun Square.cell(bottom: Side): Cell =
    if (bottom == Side.WHITE) Cell(file, 7 - rank) else Cell(7 - file, rank)

fun squareAt(col: Int, row: Int, bottom: Side): Square? =
    if (bottom == Side.WHITE) Square.at(col, 7 - row) else Square.at(7 - col, row)

/** The square under a point given as shares of the board, 0 to 1. Null outside. */
fun squareAtPoint(x: Float, y: Float, bottom: Side): Square? {
    if (!(x >= 0f && x < 1f && y >= 0f && y < 1f)) return null
    return squareAt((x * 8).toInt(), (y * 8).toInt(), bottom)
}

/** The square next to this one on the screen, for the arrow keys. At the edge it is the square itself. */
fun Square.step(cols: Int, rows: Int, bottom: Side): Square {
    val here = cell(bottom)
    return squareAt(here.col + cols, here.row + rows, bottom) ?: this
}

/** A place on the board in squares, from its top left corner. */
data class BoardPoint(val x: Float, val y: Float)

/** The top left corner of a badge, in squares: over the top right corner of the square and never outside the board. */
fun badgeOrigin(square: Square, bottom: Side): BoardPoint {
    val (col, row) = square.cell(bottom)
    return BoardPoint(
        x = minOf(col + 1 - RcBoardTokens.badge + RcBoardTokens.badgeOffset, 8 - RcBoardTokens.badge),
        y = maxOf(row - RcBoardTokens.badgeOffset, 0f),
    )
}

/** An arrow in a space of 800 by 800 over the board. [shaft] has a corner for a knight. */
class ArrowShape(val shaft: List<BoardPoint>, val tip: BoardPoint, val baseLeft: BoardPoint, val baseRight: BoardPoint)

/** Null for an arrow to its own square. */
fun arrowShape(from: Square, to: Square, bottom: Side): ArrowShape? {
    if (from == to) return null
    val a = from.centre(bottom)
    val b = to.centre(bottom)
    val files = abs(from.file - to.file)
    val ranks = abs(from.rank - to.rank)
    val knight = (files == 1 && ranks == 2) || (files == 2 && ranks == 1)
    // An L goes along its long leg first.
    val corner = when {
        !knight -> null
        abs(b.x - a.x) > abs(b.y - a.y) -> BoardPoint(b.x, a.y)
        else -> BoardPoint(a.x, b.y)
    }
    val last = direction(corner ?: a, b)
    val tip = BoardPoint(b.x - last.x * RcBoardTokens.arrowTipInset, b.y - last.y * RcBoardTokens.arrowTipInset)
    val base = BoardPoint(tip.x - last.x * RcBoardTokens.arrowHeadLength, tip.y - last.y * RcBoardTokens.arrowHeadLength)
    val half = RcBoardTokens.arrowHeadHalfWidth
    val first = direction(a, corner ?: b)
    val start = BoardPoint(a.x + first.x * RcBoardTokens.arrowStartInset, a.y + first.y * RcBoardTokens.arrowStartInset)
    return ArrowShape(
        shaft = listOfNotNull(start, corner, base),
        tip = tip,
        baseLeft = BoardPoint(base.x - last.y * half, base.y + last.x * half),
        baseRight = BoardPoint(base.x + last.y * half, base.y - last.x * half),
    )
}

private fun Square.centre(bottom: Side): BoardPoint {
    val (col, row) = cell(bottom)
    val unit = RcBoardTokens.arrowSpace / 8
    return BoardPoint((col + 0.5f) * unit, (row + 0.5f) * unit)
}

private fun direction(from: BoardPoint, to: BoardPoint): BoardPoint {
    val length = hypot(to.x - from.x, to.y - from.y).takeIf { it > 0 } ?: 1f
    return BoardPoint((to.x - from.x) / length, (to.y - from.y) / length)
}

/** True for a placement that can be drawn: eight ranks of eight, without two numbers in a row. */
fun isDrawablePlacement(fen: String): Boolean {
    val ranks = fen.trim().substringBefore(' ').split('/')
    return ranks.size == 8 && ranks.all { rank ->
        var files = 0
        var afterNumber = false
        for (letter in rank) {
            when {
                letter in '1'..'8' -> {
                    if (afterNumber) return@all false
                    files += letter - '0'
                    afterNumber = true
                }
                letter.lowercaseChar() in "kqrbnp" -> {
                    files++
                    afterNumber = false
                }
                else -> return@all false
            }
        }
        files == 8
    }
}
