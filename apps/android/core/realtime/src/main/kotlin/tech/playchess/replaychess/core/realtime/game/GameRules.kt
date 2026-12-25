package tech.playchess.replaychess.core.realtime.game

import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.FenException
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.IllegalMove
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.UciMove
import tech.playchess.replaychess.core.chess.rules.isPromotionMove
import tech.playchess.replaychess.core.chess.rules.splitMoves
import tech.playchess.replaychess.core.data.model.GameSnapshot
import tech.playchess.replaychess.core.data.model.Sides
import tech.playchess.replaychess.core.data.model.SquarePair
import tech.playchess.replaychess.core.realtime.wire.moveList

/** What the reducer and the view state ask of the rules of chess. */
internal object GameRules {
    /** [state] after the move. */
    class Played(val state: GameSnapshot, val uci: String, val san: String)

    private class Cached(val startFen: String, val moves: String, val line: GameLine)

    /** The last position: every move, event and view asks about the one before. */
    @Volatile
    private var last: Cached? = null

    /** [state] with one more move, or null when the move is not legal there. */
    fun play(state: GameSnapshot, uci: String): Played? {
        val line = line(state) ?: return null
        if (line.size != state.moveList.size) return null
        val next = line.play(uci) ?: return null
        val move = checkNotNull(next.lastMove)
        val moves = next.ucis.joinToString(" ")
        last = Cached(state.startFen, moves, next)
        return Played(state.copy(moves = moves, fen = next.fen, turn = next.turn, inCheck = next.isCheck), move.uci, move.san)
    }

    /** The position after the first [count] moves of the game. */
    fun fenAt(state: GameSnapshot, count: Int): String = line(state)?.prefix(count)?.fen ?: state.fen

    /** The line up to the first move that is not legal; null for a start position that cannot be read. */
    private fun line(state: GameSnapshot): GameLine? {
        last?.takeIf { it.startFen == state.startFen && it.moves == state.moves }?.let { return it.line }
        val moves = splitMoves(state.moves)
        val line = when (val replay = GameLine.replay(state.startFen, moves)) {
            is GameLine.Replay.Ok -> replay.line
            is GameLine.Replay.Illegal -> GameLine.replay(state.startFen, moves.take(replay.index)).lineOrNull
            is GameLine.Replay.BadFen -> null
        } ?: return null
        last = Cached(state.startFen, state.moves, line)
        return line
    }

    fun squares(uci: String): SquarePair? = UciMove.parse(uci)?.let { SquarePair(it.from.name, it.to.name) }

    fun isPromotion(fen: String, squares: SquarePair): Boolean {
        val move = UciMove.parse(squares.from + squares.to) ?: return false
        return isPromotionMove(fen, move.from, move.to)
    }

    fun kingSquare(fen: String, side: Side): String? = try {
        Chess(fen).king(side)?.name
    } catch (_: FenException) {
        null
    }

    fun explain(fen: String, from: String, to: String, mover: Side?, names: Sides<String>): IllegalMove? {
        val move = UciMove.parse(from + to) ?: return null
        return try {
            IllegalMove.explain(fen, move.from, move.to, mover) { names[it] }
        } catch (_: FenException) {
            null
        }
    }
}
