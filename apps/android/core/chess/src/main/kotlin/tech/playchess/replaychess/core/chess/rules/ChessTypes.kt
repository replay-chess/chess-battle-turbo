package tech.playchess.replaychess.core.chess.rules

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** A player's colour. [letter] is what FEN, the API and the socket use. */
@Serializable
enum class Side(val letter: Char) {
    @SerialName("w")
    WHITE('w'),

    @SerialName("b")
    BLACK('b'),
    ;

    val opposite: Side get() = if (this == WHITE) BLACK else WHITE

    /** "White" or "Black", for sentences. */
    val label: String get() = if (this == WHITE) "White" else "Black"

    /** "w" or "b". */
    val wire: String get() = letter.toString()

    companion object {
        fun ofWire(wire: String?): Side? = when (wire) {
            "w" -> WHITE
            "b" -> BLACK
            else -> null
        }

        /** The side that makes the move with this absolute ply (0 is White's first move). */
        fun ofPly(absolutePly: Int): Side = if (Math.floorMod(absolutePly, 2) == 0) WHITE else BLACK
    }
}

/** [letter] is the lower-case FEN letter, [label] the English word, [value] the material: 1, 3, 3, 5, 9 and 0 for the king. */
@Serializable
enum class PieceKind(val letter: Char, val label: String, val value: Int) {
    @SerialName("p")
    PAWN('p', "pawn", 1),

    @SerialName("n")
    KNIGHT('n', "knight", 3),

    @SerialName("b")
    BISHOP('b', "bishop", 3),

    @SerialName("r")
    ROOK('r', "rook", 5),

    @SerialName("q")
    QUEEN('q', "queen", 9),

    @SerialName("k")
    KING('k', "king", 0),
    ;

    companion object {
        /** Null for anything that is not one of `pnbrqk` in lower case. */
        fun ofLetter(letter: Char): PieceKind? = when (letter) {
            'p' -> PAWN
            'n' -> KNIGHT
            'b' -> BISHOP
            'r' -> ROOK
            'q' -> QUEEN
            'k' -> KING
            else -> null
        }
    }
}

data class Piece(val side: Side, val kind: PieceKind) {
    /** `N` for a white knight, `n` for a black one. */
    val fenLetter: Char get() = if (side == Side.WHITE) kind.letter.uppercaseChar() else kind.letter

    companion object {
        fun ofFenLetter(letter: Char): Piece? {
            val lower = letter.lowercaseChar()
            val kind = PieceKind.ofLetter(lower) ?: return null
            return Piece(if (letter == lower) Side.BLACK else Side.WHITE, kind)
        }
    }
}

/** One of the 64 squares in reading order from White's side: a8 is 0, h8 is 7, a1 is 56, h1 is 63. */
@JvmInline
value class Square(val index: Int) : Comparable<Square> {
    /** 0 is the a-file. */
    val file: Int get() = index and 7

    /** 0 is the first rank. */
    val rank: Int get() = 7 - (index shr 3)

    /** `a` to `h`. */
    val fileLetter: Char get() = 'a' + file

    /** `e4`. */
    val name: String get() = "$fileLetter${rank + 1}"

    val isLight: Boolean get() = ((index shr 3) + file) % 2 == 0

    /** The square [files] to the right and [ranks] up, from White's side; null outside the board. */
    fun offset(files: Int, ranks: Int): Square? = at(file + files, rank + ranks)

    override fun compareTo(other: Square): Int = index.compareTo(other.index)

    override fun toString(): String = name

    companion object {
        /** a8, b8 … h1. */
        val all: List<Square> = List(64) { Square(it) }

        /** [file] and [rank] count from 0; null outside the board. */
        fun at(file: Int, rank: Int): Square? =
            if (file in 0..7 && rank in 0..7) Square((7 - rank) * 8 + file) else null

        /** `e4`; null for anything else. */
        fun parse(name: String): Square? = if (name.length == 2) parse(name, 0) else null

        /** For names written in the code. */
        fun of(name: String): Square = requireNotNull(parse(name)) { "$name is not a square" }

        internal fun parse(text: String, start: Int): Square? {
            val file = text[start]
            val rank = text[start + 1]
            return if (file in 'a'..'h' && rank in '1'..'8') Square(('8' - rank) * 8 + (file - 'a')) else null
        }
    }
}

/** From, to and promotion piece: `e2e4`, `e7e8q`. It says nothing about legality. */
data class UciMove(val from: Square, val to: Square, val promotion: PieceKind? = null) {
    val uci: String get() = from.name + to.name + (promotion?.letter ?: "")

    override fun toString(): String = uci

    companion object {
        /** Null unless [uci] is four letters of two squares, with `q`, `r`, `b` or `n` as an optional fifth. */
        fun parse(uci: String): UciMove? {
            if (uci.length !in 4..5) return null
            val from = Square.parse(uci, 0) ?: return null
            val to = Square.parse(uci, 2) ?: return null
            if (uci.length == 4) return UciMove(from, to)
            val promotion = PieceKind.ofLetter(uci[4]) ?: return null
            return if (promotion in PROMOTIONS) UciMove(from, to, promotion) else null
        }

        private val PROMOTIONS = setOf(PieceKind.QUEEN, PieceKind.ROOK, PieceKind.BISHOP, PieceKind.KNIGHT)
    }
}

/** A legal move that was played or can be played. */
data class Move(
    val side: Side,
    val piece: PieceKind,
    val from: Square,
    val to: Square,
    /** The pawn for en passant. */
    val captured: PieceKind?,
    val promotion: PieceKind?,
    val castling: Wing?,
    val isEnPassant: Boolean,
    /** `Nbd7`, `exd6`, `O-O-O`, `Rd8#`. */
    val san: String,
) {
    val uci: String get() = UciMove(from, to, promotion).uci
    val isCapture: Boolean get() = captured != null
    val isCheck: Boolean get() = san.endsWith('+') || san.endsWith('#')
    val isMate: Boolean get() = san.endsWith('#')
}

/** The side of the board a king castles to. */
enum class Wing { KINGSIDE, QUEENSIDE }

data class CastlingRights(val kingside: Boolean, val queenside: Boolean) {
    operator fun get(wing: Wing): Boolean = if (wing == Wing.KINGSIDE) kingside else queenside
}

class FenException(message: String) : IllegalArgumentException(message)
