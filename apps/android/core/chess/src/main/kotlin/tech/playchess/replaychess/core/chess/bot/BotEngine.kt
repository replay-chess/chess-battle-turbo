package tech.playchess.replaychess.core.chess.bot

import tech.playchess.replaychess.core.chess.engine.EngineLine
import tech.playchess.replaychess.core.chess.rules.Chess

/**
 * Which move the bot plays, given the lines of the engine. The choice depends only on the game's reference and the ply, so
 * a game that is resumed goes on the same way, and the web makes the same choice from the same lines.
 */
object BotEngine {
    /**
     * @param ref the game's reference, or [practiceSeed]
     * @param ply the absolute ply: the start ply plus the moves played
     * @param fen the position the bot moves in
     * @param lines the engine's lines, best first
     * @return the move in UCI, or "" when there is no legal move
     */
    fun chooseMove(ref: String, ply: Int, fen: String, weaken: Weakening?, lines: List<EngineLine>): String {
        val best = lines.firstOrNull() ?: return Chess(fen).legalUciMoves().firstOrNull()?.uci.orEmpty()
        if ((best.mateIn ?: 0) > 0 || weaken == null) return best.uci
        val random = Mulberry32(hash(ref) + ply)
        val roll = random.next()
        if (roll < weaken.randomPct) {
            val moves = Chess(fen).legalUciMoves().map { it.uci }.filterNot { allowsMateInOne(fen, it) }
            return if (moves.isEmpty()) best.uci else moves[random.below(moves.size)]
        }
        if (roll < weaken.randomPct + weaken.altPct) {
            val others = lines.drop(1).take(3)
                .filter { score(best) - score(it) < weaken.maxLossCp && !allowsMateInOne(fen, it.uci) }
            if (others.isNotEmpty()) return others[random.below(others.size)].uci
        }
        return best.uci
    }

    /** Centipawns, with mates as very large numbers so that all lines compare. */
    fun score(line: EngineLine): Int {
        val mate = line.mateIn ?: return line.centipawns
        return if (mate > 0) MATE_SCORE - mate else -MATE_SCORE - mate
    }

    /** Whether the opponent can mate at once after [uci]. True for a move that is not legal. */
    fun allowsMateInOne(fen: String, uci: String): Boolean {
        val chess = Chess(fen)
        return chess.play(uci) == null || chess.hasMateInOne
    }

    /** The seed of a Practice game; [source] is `game`, `position` or `fen`. */
    fun practiceSeed(source: String): String = "practice:$source"

    /** 32-bit FNV-1a over the UTF-16 units. */
    fun hash(text: String): Int = text.fold(0x811c9dc5.toInt()) { hash, letter -> (hash xor letter.code) * 0x01000193 }

    private const val MATE_SCORE = 100_000
}

/** The web's small random generator: the same seed gives the same numbers there and here. */
class Mulberry32(seed: Int) {
    private var state = seed

    /** From 0 up to but not including 1. */
    fun next(): Double {
        state += 0x6d2b79f5
        var t = state
        t = (t xor (t ushr 15)) * (t or 1)
        t = t xor (t + (t xor (t ushr 7)) * (t or 61))
        return (t xor (t ushr 14)).toUInt().toDouble() / 4_294_967_296.0
    }

    /** A whole number from 0 up to but not including [count]. */
    fun below(count: Int): Int = (next() * count).toInt()
}
