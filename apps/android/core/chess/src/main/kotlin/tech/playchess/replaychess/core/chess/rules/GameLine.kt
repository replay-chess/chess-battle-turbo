package tech.playchess.replaychess.core.chess.rules

/**
 * A start position and the moves played from it. It never changes, so a view model can put it in its state and any thread
 * can read it: [play] and [takeBack] give a new line.
 */
class GameLine private constructor(
    val startFen: String,
    /** Never handed out and never changed: a query plays and takes back moves on the board it is asked of. */
    private val board: Chess,
) {
    val moves: List<Move> = board.history

    /** The absolute ply of the start position. */
    val startPly: Int = Fen.startPlyOf(startFen)
    val fen: String = board.fen
    val turn: Side = board.turn
    val isCheck: Boolean = board.isCheck

    /** Set when the board ended the game. */
    val end: GameEnd? = board.detectEnd()

    val size: Int get() = moves.size

    /** The absolute ply: how many moves were played since White's first move of the whole game. */
    val ply: Int get() = startPly + moves.size
    val lastMove: Move? get() = moves.lastOrNull()
    val ucis: List<String> get() = moves.map { it.uci }
    val sans: List<String> get() = moves.map { it.san }

    /** The king that is in check. */
    val checkSquare: Square? = if (isCheck) board.king(turn) else null

    /** A board of your own at this position, with the whole history. */
    fun toChess(): Chess = board.copy()

    /** Null when the move is not legal. The end of the game does not stop it: ask [end]. */
    fun play(uci: String): GameLine? = next { play(uci) }

    fun play(move: UciMove): GameLine? = next { play(move) }

    fun playSan(san: String): GameLine? = next { playSan(san) }

    private inline fun next(move: Chess.() -> Move?): GameLine? {
        val copy = board.copy()
        return if (copy.move() == null) null else GameLine(startFen, copy)
    }

    /** Without the last [count] moves; the start position when there are fewer. */
    fun takeBack(count: Int = 1): GameLine {
        if (count <= 0 || moves.isEmpty()) return this
        val copy = board.copy()
        repeat(count.coerceAtMost(moves.size)) { copy.undo() }
        return GameLine(startFen, copy)
    }

    /** The first [count] moves of this line. */
    fun prefix(count: Int): GameLine = takeBack(moves.size - count.coerceAtLeast(0))

    /** The FEN after every ply, the start position first: `size + 1` of them. */
    fun fens(): List<String> {
        val chess = Chess(startFen)
        return listOf(chess.fen) + moves.map { move ->
            chess.play(move.uci)
            chess.fen
        }
    }

    override fun equals(other: Any?): Boolean =
        other is GameLine && other.startFen == startFen && other.moves == moves

    override fun hashCode(): Int = 31 * startFen.hashCode() + moves.hashCode()

    override fun toString(): String = "GameLine($startFen, ${ucis.joinToString(" ")})"

    /** What came of playing a list of moves. */
    sealed interface Replay {
        data class Ok(val line: GameLine) : Replay

        /** [uci] at [index] (from 0) is the first move that is not legal. */
        data class Illegal(val index: Int, val uci: String) : Replay

        data class BadFen(val error: String) : Replay

        val lineOrNull: GameLine? get() = (this as? Ok)?.line
    }

    companion object {
        /** @throws FenException */
        fun start(fen: String = INITIAL_FEN): GameLine = GameLine(fen, Chess(fen))

        fun replay(startFen: String, ucis: List<String>): Replay {
            val chess = try {
                Chess(startFen)
            } catch (e: FenException) {
                return Replay.BadFen(e.message.orEmpty())
            }
            ucis.forEachIndexed { index, uci -> chess.play(uci) ?: return Replay.Illegal(index, uci) }
            return Replay.Ok(GameLine(startFen, chess))
        }

        /** Moves separated by spaces, as the API and the socket write them. */
        fun replay(startFen: String, moves: String): Replay = replay(startFen, splitMoves(moves))

        /** Null when a move does not fit the position. */
        fun replaySan(startFen: String, sans: List<String>): GameLine? {
            val chess = try {
                Chess(startFen)
            } catch (_: FenException) {
                return null
            }
            for (san in sans) chess.playSan(san) ?: return null
            return GameLine(startFen, chess)
        }
    }
}

/** "" gives no moves. */
fun splitMoves(moves: String): List<String> = moves.split(' ', '\n', '\t', '\r').filter { it.isNotEmpty() }
