/*
 * This file is a port to Kotlin of the move generator of chess.js 1.4.0 (https://github.com/jhlywa/chess.js).
 *
 * Copyright (c) 2025, Jeff Hlywa (jhlywa@gmail.com)
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
 * following conditions are met:
 *
 * 1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following
 *    disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following
 *    disclaimer in the documentation and/or other materials provided with the distribution.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
 * INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
 * SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF
 * THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
package tech.playchess.replaychess.core.chess.rules

/** One generated move. Squares are 0x88 squares, pieces are the codes of [Position]. */
internal class RawMove(
    val from: Int,
    val to: Int,
    val piece: Int,
    val captured: Int,
    val promotion: Int,
    val flags: Int,
) {
    fun has(mask: Int): Boolean = flags and mask != 0
}

/**
 * The board of chess.js: 128 cells of which 64 exist (`square and 0x88 == 0`), a8 = 0, h1 = 119. The order of generated
 * moves is the order of chess.js, because the weakened bot picks a move by its number in the list.
 *
 * One difference: chess.js castles a king off the board when a FEN gives castling rights to a king near the edge. Here that
 * move does not exist.
 */
internal class Position {
    /** 0 is empty, else a piece code 1 to 6, plus 8 for Black. */
    val board = ByteArray(CELLS)
    val kings = intArrayOf(NONE, NONE)
    val castling = intArrayOf(0, 0)

    /** 0 is White, 1 is Black. */
    var turn = WHITE

    /** Set after a double step when an enemy pawn stands beside it, whether or not it may capture. */
    var enPassant = NONE
    var halfmoves = 0
    var fullmoves = 1

    fun copy(): Position {
        val other = Position()
        board.copyInto(other.board)
        kings.copyInto(other.kings)
        castling.copyInto(other.castling)
        other.turn = turn
        other.enPassant = enPassant
        other.halfmoves = halfmoves
        other.fullmoves = fullmoves
        return other
    }

    // Castling rights of a FEN are not checked against the pieces, so a rook may be looked for outside the array.
    private fun cell(square: Int): Int = if (square in 0 until CELLS) board[square].toInt() else 0

    private fun setCell(square: Int, value: Int) {
        if (square in 0 until CELLS) board[square] = value.toByte()
    }

    fun isAttacked(by: Int, square: Int): Boolean {
        for (from in 0 until CELLS) if (attacks(by, from, square)) return true
        return false
    }

    /** The squares of [by]'s pieces that attack [square], pins ignored, in board order. */
    fun attackers(by: Int, square: Int): List<Int> = (0 until CELLS).filter { attacks(by, it, square) }

    private fun attacks(by: Int, from: Int, square: Int): Boolean {
        if (from and OFF != 0) return false
        val piece = board[from].toInt()
        if (piece == 0 || piece shr 3 != by || from == square) return false
        val difference = from - square
        val index = difference + 119
        val kind = piece and 7
        if (ATTACKS[index] and (1 shl (kind - 1)) == 0) return false
        if (kind == PAWN) return if (difference > 0) by == WHITE else by == BLACK
        if (kind == KNIGHT || kind == KING) return true
        val step = RAYS[index]
        var between = from + step
        while (between != square) {
            if (board[between].toInt() != 0) return false
            between += step
        }
        return true
    }

    fun isKingAttacked(side: Int): Boolean = kings[side] != NONE && isAttacked(side xor 1, kings[side])

    fun legalMoves(kind: Int = ANY, only: Int = NONE): List<RawMove> {
        val moves = pseudoMoves(kind, only)
        val us = turn
        if (kings[us] == NONE) return moves
        return moves.filter { isLegal(it, us) }
    }

    fun hasLegalMove(): Boolean {
        val us = turn
        return pseudoMoves(ANY, NONE).any { kings[us] == NONE || isLegal(it, us) }
    }

    private fun isLegal(move: RawMove, us: Int): Boolean {
        val undo = make(move)
        val legal = !isKingAttacked(us)
        unmake(undo)
        return legal
    }

    /** Moves that may leave the own king in check. [kind] is a piece code or [ANY], [only] a square or [NONE]. */
    fun pseudoMoves(kind: Int, only: Int): List<RawMove> {
        val moves = ArrayList<RawMove>(48)
        val us = turn
        val them = us xor 1
        val first = if (only == NONE) 0 else only
        val last = if (only == NONE) CELLS - 1 else only
        for (from in first..last) {
            if (from and OFF != 0) continue
            val piece = board[from].toInt()
            if (piece == 0 || piece shr 3 != us) continue
            val type = piece and 7
            if (kind != ANY && kind != type) continue
            if (type == PAWN) pawnMoves(moves, from, us, them) else pieceMoves(moves, from, type, us)
        }
        if ((kind == ANY || kind == KING) && (only == NONE || only == kings[us])) castlingMoves(moves, us, them)
        return moves
    }

    private fun pawnMoves(moves: MutableList<RawMove>, from: Int, us: Int, them: Int) {
        val forward = if (us == WHITE) -16 else 16
        val single = from + forward
        // A pawn on its last rank cannot be there: a FEN with one is refused.
        if (cell(single) == 0) {
            add(moves, from, single, PAWN, 0, NORMAL)
            val double = single + forward
            if (from shr 4 == (if (us == WHITE) 6 else 1) && cell(double) == 0) add(moves, from, double, PAWN, 0, BIG_PAWN)
        }
        pawnCapture(moves, from, from + forward + if (us == WHITE) -1 else 1, them)
        pawnCapture(moves, from, from + forward + if (us == WHITE) 1 else -1, them)
    }

    private fun pawnCapture(moves: MutableList<RawMove>, from: Int, to: Int, them: Int) {
        if (to and OFF != 0) return
        val target = board[to].toInt()
        if (target != 0 && target shr 3 == them) {
            add(moves, from, to, PAWN, target and 7, CAPTURE)
        } else if (to == enPassant) {
            add(moves, from, to, PAWN, PAWN, EP_CAPTURE)
        }
    }

    private fun pieceMoves(moves: MutableList<RawMove>, from: Int, type: Int, us: Int) {
        val slides = type != KNIGHT && type != KING
        for (step in PIECE_STEPS[type]) {
            var to = from + step
            while (to and OFF == 0) {
                val target = board[to].toInt()
                if (target == 0) {
                    add(moves, from, to, type, 0, NORMAL)
                } else {
                    if (target shr 3 != us) add(moves, from, to, type, target and 7, CAPTURE)
                    break
                }
                if (!slides) break
                to += step
            }
        }
    }

    private fun castlingMoves(moves: MutableList<RawMove>, us: Int, them: Int) {
        val king = kings[us]
        if (king == NONE) return
        if (castling[us] and KING_WING != 0) {
            val to = king + 2
            if (to and OFF == 0 && cell(king + 1) == 0 && cell(to) == 0 && isSafePath(them, king, king + 1, to)) {
                add(moves, king, to, KING, 0, KING_WING)
            }
        }
        if (castling[us] and QUEEN_WING != 0) {
            val to = king - 2
            val isClear = cell(king - 1) == 0 && cell(to) == 0 && cell(king - 3) == 0
            if (to and OFF == 0 && isClear && isSafePath(them, king, king - 1, to)) {
                add(moves, king, to, KING, 0, QUEEN_WING)
            }
        }
    }

    private fun isSafePath(them: Int, king: Int, middle: Int, to: Int): Boolean =
        !isAttacked(them, king) && !isAttacked(them, middle) && !isAttacked(them, to)

    private fun add(moves: MutableList<RawMove>, from: Int, to: Int, piece: Int, captured: Int, flags: Int) {
        val row = to shr 4
        if (piece == PAWN && (row == 0 || row == 7)) {
            for (promotion in PROMOTIONS) moves += RawMove(from, to, piece, captured, promotion, flags or PROMOTION)
        } else {
            moves += RawMove(from, to, piece, captured, 0, flags)
        }
    }

    /** What [unmake] needs to go back. */
    class Undo(
        val move: RawMove,
        val whiteKing: Int,
        val blackKing: Int,
        val turn: Int,
        val whiteCastling: Int,
        val blackCastling: Int,
        val enPassant: Int,
        val halfmoves: Int,
        val fullmoves: Int,
    )

    fun make(move: RawMove): Undo {
        val undo = Undo(move, kings[0], kings[1], turn, castling[0], castling[1], enPassant, halfmoves, fullmoves)
        val us = turn
        val them = us xor 1
        val back = if (us == WHITE) 16 else -16
        shift(move.from, move.to)
        if (move.has(EP_CAPTURE)) setCell(move.to + back, 0)
        if (move.promotion != 0) setCell(move.to, code(us, move.promotion))
        if (cell(move.to) and 7 == KING) {
            kings[us] = move.to
            if (move.has(KING_WING)) shift(move.to + 1, move.to - 1) else if (move.has(QUEEN_WING)) shift(move.to - 2, move.to + 1)
            castling[us] = 0
        }
        // A rook that moves or is captured takes its castling right with it.
        castling[us] = castling[us] and rightLost(us, move.from).inv()
        castling[them] = castling[them] and rightLost(them, move.to).inv()
        enPassant = NONE
        if (move.has(BIG_PAWN) && (isPawn(move.to - 1, them) || isPawn(move.to + 1, them))) enPassant = move.to + back
        if (move.piece == PAWN || move.has(CAPTURE or EP_CAPTURE)) halfmoves = 0 else halfmoves++
        if (us == BLACK) fullmoves++
        turn = them
        return undo
    }

    fun unmake(undo: Undo) {
        val move = undo.move
        kings[0] = undo.whiteKing
        kings[1] = undo.blackKing
        turn = undo.turn
        castling[0] = undo.whiteCastling
        castling[1] = undo.blackCastling
        enPassant = undo.enPassant
        halfmoves = undo.halfmoves
        fullmoves = undo.fullmoves
        val us = turn
        val them = us xor 1
        shift(move.to, move.from)
        setCell(move.from, code(us, move.piece))
        if (move.has(EP_CAPTURE)) {
            setCell(move.to + if (us == WHITE) 16 else -16, code(them, PAWN))
        } else if (move.captured != 0) {
            setCell(move.to, code(them, move.captured))
        }
        if (move.has(KING_WING)) shift(move.to - 1, move.to + 1) else if (move.has(QUEEN_WING)) shift(move.to + 1, move.to - 2)
    }

    private fun shift(from: Int, to: Int) {
        setCell(to, cell(from))
        setCell(from, 0)
    }

    private fun isPawn(square: Int, side: Int): Boolean = square and OFF == 0 && cell(square) == code(side, PAWN)

    fun perft(depth: Int): Long {
        val us = turn
        var nodes = 0L
        for (move in pseudoMoves(ANY, NONE)) {
            val undo = make(move)
            if (!isKingAttacked(us)) nodes += if (depth > 1) perft(depth - 1) else 1
            unmake(undo)
        }
        return nodes
    }

    /**
     * Two positions are the same for the threefold rule when the pieces, the castling rights, the side to move and the
     * en passant file are the same. The file counts even when the capture is not legal, as in chess.js.
     */
    fun key(): String {
        val key = CharArray(66)
        var at = 0
        for (square in 0 until CELLS) if (square and OFF == 0) key[at++] = board[square].toInt().toChar()
        key[64] = (castling[0] or (castling[1] shl 2) or (turn shl 4)).toChar()
        key[65] = (if (enPassant == NONE) 8 else enPassant and 7).toChar()
        return String(key)
    }

    companion object {
        private const val CELLS = 128
        const val OFF = 0x88
        const val NONE = -1
        const val ANY = -1
        const val WHITE = 0
        const val BLACK = 1

        const val PAWN = 1
        const val KNIGHT = 2
        const val BISHOP = 3
        const val ROOK = 4
        const val QUEEN = 5
        const val KING = 6

        // Castling rights use the same two bits as the flags of the castling moves.
        const val KING_WING = 1
        const val QUEEN_WING = 2
        const val NORMAL = 0
        const val CAPTURE = 4
        const val BIG_PAWN = 8
        const val EP_CAPTURE = 16
        const val PROMOTION = 32

        private val PROMOTIONS = intArrayOf(KNIGHT, BISHOP, ROOK, QUEEN)
        private val ALL_STEPS = intArrayOf(-17, -16, -15, 1, 17, 16, 15, -1)
        private val PIECE_STEPS = arrayOf(
            intArrayOf(),
            intArrayOf(),
            intArrayOf(-18, -33, -31, -14, 18, 33, 31, 14),
            intArrayOf(-17, -15, 17, 15),
            intArrayOf(-16, 1, 16, -1),
            ALL_STEPS,
            ALL_STEPS,
        )

        fun code(side: Int, kind: Int): Int = kind or (side shl 3)

        private fun rightLost(side: Int, square: Int): Int = when (square) {
            (if (side == WHITE) 112 else 0) -> QUEEN_WING
            (if (side == WHITE) 119 else 7) -> KING_WING
            else -> 0
        }

        /** By `from - to + 119`: one bit per piece code that reaches that far on an empty board. */
        private val ATTACKS = IntArray(239)

        /** By `from - to + 119`: the step from `from` towards `to` along a line, 0 when they are not on one. */
        private val RAYS = IntArray(239)

        init {
            val lines = ALL_STEPS
            for (step in lines) {
                val slider = if (step % 16 == 0 || step == 1 || step == -1) ROOK else BISHOP
                for (distance in 1..7) {
                    // `from - to` is the way back, so the step towards `to` has the other sign.
                    val index = -step * distance + 119
                    if (index !in 0..238) continue
                    RAYS[index] = step
                    ATTACKS[index] = ATTACKS[index] or bit(slider) or bit(QUEEN)
                    if (distance == 1) ATTACKS[index] = ATTACKS[index] or bit(KING)
                    if (distance == 1 && slider == BISHOP) ATTACKS[index] = ATTACKS[index] or bit(PAWN)
                }
            }
            for (step in PIECE_STEPS[KNIGHT]) ATTACKS[step + 119] = ATTACKS[step + 119] or bit(KNIGHT)
        }

        private fun bit(kind: Int): Int = 1 shl (kind - 1)
    }
}
