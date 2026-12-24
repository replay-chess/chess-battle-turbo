package tech.playchess.replaychess.core.chess.rules

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sign

/** Why a move is refused. [text] ends the sentence of [toast]. */
data class IllegalMove(val reason: Reason, val text: String) {
    /** "That move isn’t legal: the knight on d7 blocks the d-file." */
    val toast: String get() = "That move isn’t legal: $text"

    enum class Reason(val id: String) {
        NOT_YOUR_TURN("not_your_turn"),
        OPPONENT_PIECE("opponent_piece"),
        OWN_PIECE_ON_TARGET("own_piece_on_target"),
        PATTERN_KNIGHT("pattern_knight"),
        PATTERN_BISHOP("pattern_bishop"),
        PATTERN_ROOK("pattern_rook"),
        PATTERN_QUEEN("pattern_queen"),
        PATTERN_KING("pattern_king"),
        PATTERN_PAWN("pattern_pawn"),
        BLOCKED("blocked"),
        IN_CHECK("in_check"),
        PINNED("pinned"),
        EXPOSES_KING("exposes_king"),
        CASTLE_OUT_OF_CHECK("castle_out_of_check"),
        CASTLE_THROUGH_CHECK("castle_through_check"),
        CASTLE_KING_MOVED("castle_king_moved"),
        CASTLE_ROOK_MOVED("castle_rook_moved"),
        CASTLE_BLOCKED("castle_blocked"),
        EN_PASSANT("en_passant"),
        FALLBACK("fallback"),
    }

    companion object {
        /**
         * The first reason that fits, or null when the move is legal.
         *
         * @param mover the player who tries to move; the side to move when null
         * @param nameOf how to call the players, "White" and "Black" unless their names are known
         */
        fun explain(
            chess: Chess,
            from: Square,
            to: Square,
            mover: Side? = null,
            nameOf: (Side) -> String = Side::label,
        ): IllegalMove? {
            val side = mover ?: chess.turn
            val opponent = nameOf(side.opposite)
            if (side != chess.turn) return IllegalMove(Reason.NOT_YOUR_TURN, "it’s $opponent’s move.")
            val piece = chess[from] ?: return WENT_BACK
            if (piece.side != side) return IllegalMove(Reason.OPPONENT_PIECE, "that’s $opponent’s piece.")
            if (from == to) return WENT_BACK
            if (to in chess.destinations(from)) return null
            chess[to]?.takeIf { it.side == side }?.let {
                return IllegalMove(Reason.OWN_PIECE_ON_TARGET, "your ${it.kind.label} is already on $to.")
            }
            return patternProblem(chess, piece, from, to) ?: blockedLine(chess, piece, from, to) ?: kingProblem(chess, piece, from)
        }

        /** The same for a position; a legal move gives the last-resort sentence. */
        fun explain(
            fen: String,
            from: Square,
            to: Square,
            mover: Side? = null,
            nameOf: (Side) -> String = Side::label,
        ): IllegalMove = explain(Chess(fen), from, to, mover, nameOf) ?: WENT_BACK

        private val WENT_BACK = IllegalMove(Reason.FALLBACK, "the piece went back.")

        private fun pattern(kind: PieceKind): IllegalMove = when (kind) {
            PieceKind.KNIGHT -> IllegalMove(Reason.PATTERN_KNIGHT, "a knight moves in an L shape.")
            PieceKind.BISHOP -> IllegalMove(Reason.PATTERN_BISHOP, "a bishop moves diagonally.")
            PieceKind.ROOK -> IllegalMove(Reason.PATTERN_ROOK, "a rook moves along ranks and files.")
            PieceKind.QUEEN -> IllegalMove(Reason.PATTERN_QUEEN, "a queen moves along ranks, files and diagonals.")
            PieceKind.KING -> IllegalMove(Reason.PATTERN_KING, "the king moves one square at a time.")
            PieceKind.PAWN -> IllegalMove(Reason.PATTERN_PAWN, "a pawn moves straight ahead and captures diagonally.")
        }

        /** The piece does not move like that, or it is a castling move or a pawn move with a reason of its own. */
        private fun patternProblem(chess: Chess, piece: Piece, from: Square, to: Square): IllegalMove? {
            val files = to.file - from.file
            val ranks = to.rank - from.rank
            val isStraight = files == 0 || ranks == 0
            val isDiagonal = abs(files) == abs(ranks)
            val fits = when (piece.kind) {
                PieceKind.KNIGHT -> abs(files * ranks) == 2
                PieceKind.BISHOP -> isDiagonal
                PieceKind.ROOK -> isStraight
                PieceKind.QUEEN -> isStraight || isDiagonal
                PieceKind.KING -> {
                    val home = if (piece.side == Side.WHITE) 0 else 7
                    if (from == Square.at(4, home) && ranks == 0 && abs(files) == 2) {
                        return castlingProblem(chess, piece.side, if (files > 0) Wing.KINGSIDE else Wing.QUEENSIDE)
                    }
                    abs(files) <= 1 && abs(ranks) <= 1
                }
                PieceKind.PAWN -> return pawnProblem(chess, piece, from, to)
            }
            return if (fits) null else pattern(piece.kind)
        }

        private fun pawnProblem(chess: Chess, piece: Piece, from: Square, to: Square): IllegalMove? {
            val up = if (piece.side == Side.WHITE) 1 else -1
            val files = to.file - from.file
            val ranks = to.rank - from.rank
            val isHome = from.rank == if (piece.side == Side.WHITE) 1 else 6
            val target = chess[to]
            if (files == 0 && ranks == up) return if (target != null) pattern(PieceKind.PAWN) else null
            if (files == 0 && ranks == 2 * up && isHome) {
                val middle = checkNotNull(from.offset(0, up))
                chess[middle]?.let { return blocked(it, middle, "${from.fileLetter}-file") }
                return if (target != null) pattern(PieceKind.PAWN) else null
            }
            if (abs(files) != 1 || ranks != up) return pattern(PieceKind.PAWN)
            if (target != null || to == chess.enPassantTarget) return null
            val beside = chess[checkNotNull(from.offset(files, 0))]
            if (beside == Piece(piece.side.opposite, PieceKind.PAWN)) {
                return IllegalMove(Reason.EN_PASSANT, "en passant is only possible right after the pawn moves two squares.")
            }
            return pattern(PieceKind.PAWN)
        }

        private fun blockedLine(chess: Chess, piece: Piece, from: Square, to: Square): IllegalMove? {
            if (piece.kind != PieceKind.BISHOP && piece.kind != PieceKind.ROOK && piece.kind != PieceKind.QUEEN) return null
            val files = to.file - from.file
            val ranks = to.rank - from.rank
            for (step in 1 until max(abs(files), abs(ranks))) {
                val square = checkNotNull(from.offset(files.sign * step, ranks.sign * step))
                val blocker = chess[square] ?: continue
                val line = when {
                    files == 0 -> "${from.fileLetter}-file"
                    ranks == 0 -> "${ORDINALS[from.rank]} rank"
                    else -> "diagonal"
                }
                return blocked(blocker, square, line)
            }
            return null
        }

        private fun blocked(blocker: Piece, square: Square, line: String) =
            IllegalMove(Reason.BLOCKED, "the ${blocker.kind.label} on $square blocks the $line.")

        /** The move fits the piece and nothing is in the way, so it is the king that forbids it. */
        private fun kingProblem(chess: Chess, piece: Piece, from: Square): IllegalMove {
            if (chess.isCheck) return IllegalMove(Reason.IN_CHECK, "your king is in check.")
            val king = chess.king(piece.side)
            val isPinned = piece.kind != PieceKind.KING && king != null &&
                chess.isAttackedWithout(from, king, piece.side.opposite)
            if (isPinned) return IllegalMove(Reason.PINNED, "the ${piece.kind.label} on $from is pinned to your king.")
            return EXPOSES_KING
        }

        private fun castlingProblem(chess: Chess, side: Side, wing: Wing): IllegalMove {
            val rights = chess.castlingRights(side)
            if (!rights.kingside && !rights.queenside) return IllegalMove(Reason.CASTLE_KING_MOVED, "your king has already moved.")
            if (!rights[wing]) return IllegalMove(Reason.CASTLE_ROOK_MOVED, "that rook has already moved.")
            val rank = if (side == Side.WHITE) 0 else 7
            val between = if (wing == Wing.KINGSIDE) 5..6 else 1..3
            if (between.any { chess[checkNotNull(Square.at(it, rank))] != null }) {
                return IllegalMove(Reason.CASTLE_BLOCKED, "there are pieces between your king and rook.")
            }
            if (chess.isCheck) return IllegalMove(Reason.CASTLE_OUT_OF_CHECK, "you can’t castle out of check.")
            val transit = checkNotNull(Square.at(if (wing == Wing.KINGSIDE) 5 else 3, rank))
            if (chess.isAttacked(transit, side.opposite)) {
                return IllegalMove(Reason.CASTLE_THROUGH_CHECK, "you can’t castle through check.")
            }
            return EXPOSES_KING
        }

        private val EXPOSES_KING = IllegalMove(Reason.EXPOSES_KING, "that would leave your king in check.")
        private val ORDINALS = listOf("1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th")
    }
}
