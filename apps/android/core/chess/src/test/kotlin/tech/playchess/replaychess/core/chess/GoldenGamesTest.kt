package tech.playchess.replaychess.core.chess

import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import tech.playchess.replaychess.core.chess.bot.BotEngine
import tech.playchess.replaychess.core.chess.bot.Mulberry32
import tech.playchess.replaychess.core.chess.bot.Weakening
import tech.playchess.replaychess.core.chess.engine.EngineLine
import tech.playchess.replaychess.core.chess.pgn.Pgn
import tech.playchess.replaychess.core.chess.pgn.PgnGame
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.Descriptions
import tech.playchess.replaychess.core.chess.rules.GameEnd
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.IllegalMove
import tech.playchess.replaychess.core.chess.rules.Premoves
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.Square
import tech.playchess.replaychess.core.chess.rules.TimeControl
import tech.playchess.replaychess.core.chess.rules.detectEnd
import tech.playchess.replaychess.core.chess.rules.flagOutcome
import java.time.Instant
import java.time.temporal.ChronoUnit
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * The same 96 random games as `golden/make-golden.mts` plays with the web's code: every legal move with its SAN in every
 * position, the ends, and every eighth ply the toasts, premoves, flags, hints, loose SAN and the bot's choices.
 */
class GoldenGamesTest {
    private val rungs = listOf(Weakening(0.55, 900, 0.45), Weakening(0.6, 200, 0.11), Weakening(0.3, 30, 0.0))

    private class Pick(seed: Int) {
        private val random = Mulberry32(seed)

        operator fun <T> invoke(from: List<T>): T = from[random.below(from.size)]
    }

    @Test
    fun `the web's answers in every position of the random games`() {
        val games = Golden.json("random-games.json").jsonArray.map { it.jsonObject }
        assertEquals(96, games.size)
        var positions = 0
        for (game in games) {
            val seed = game.int("seed")
            val answers = ArrayList<String>()
            val line = replay(seed, game.string("fen"), answers)
            assertEquals(game.string("moves"), line.ucis.joinToString(" "), "moves of game $seed")
            assertEquals(game.stringOrNull("end"), line.end?.method?.wire, "end of game $seed")
            assertEquals(game.string("answers"), Golden.hash(answers), "answers of game $seed")
            assertEquals(game.string("pgn"), Golden.hash(listOf(pgn(seed, line))), "PGN of game $seed")
            positions += line.size
        }
        assertEquals(positions, games.sumOf { it.string("moves").split(' ').size })
    }

    private fun replay(seed: Int, fen: String, answers: MutableList<String>): GameLine {
        val pick = Pick(seed)
        val chess = Chess(fen)
        val moves = ArrayList<String>()
        var end = chess.detectEnd()
        while (moves.size < 160 && end == null) {
            val legal = chess.legalMoves()
            answers += legal.joinToString(" ") { "${it.uci}=${it.san}" }
            if (moves.size % 8 == 0) extras(chess, seed, moves.size, pick, answers)
            val uci = pick(legal).uci
            chess.play(uci)
            moves += uci
            end = chess.detectEnd()
            answers += "${chess.fen} ${chess.enPassantTarget ?: "-"} ${chess.isCheck} ${end?.let(::spell) ?: "none"}"
        }
        return checkNotNull(GameLine.replay(fen, moves).lineOrNull)
    }

    private fun spell(end: GameEnd) = "${end.method.wire} ${end.winner?.wire}"

    private fun extras(chess: Chess, seed: Int, ply: Int, pick: Pick, answers: MutableList<String>) {
        val fen = chess.fen
        val legal = chess.legalMoves()
        val king = checkNotNull(chess.king(chess.turn))
        val tries = List(12) { pick(Square.all) to pick(Square.all) } +
            legal.take(3).map { it.from to it.to } +
            listOf(2, 6).map { king to checkNotNull(Square.at(it, king.rank)) }
        answers += tries.joinToString("|") { (from, to) -> "$from$to:${IllegalMove.explain(chess, from, to)?.toast ?: "legal"}" }
        for (side in Side.entries) {
            answers += Premoves.destinations(fen, side).entries
                .joinToString(" ") { (from, to) -> "$from:${to.map { it.name }.sorted().joinToString("")}" }
            answers += spell(flagOutcome(fen, side))
        }
        answers += Descriptions.selectionHint(chess, king) ?: "none"
        val move = pick(legal)
        answers += looseTexts(move.san, move.uci).joinToString(" ") { "$it>${Chess(fen).playSan(it)?.uci ?: "-"}" }
        val lines = listOf(0, 15, 90, 400).map { loss -> EngineLine(pick(legal).uci, null, 35 - loss, 1) }
        answers += rungs.joinToString(" ") { BotEngine.chooseMove("golden-$seed", ply, fen, it, lines) }
        answers += lines.joinToString(" ") { it.uci }
    }

    private fun looseTexts(san: String, uci: String) = listOf(
        san,
        san.replaceFirst("x", ""),
        "${uci.take(2)}-${uci.drop(2)}",
        uci,
        san.replaceFirst(Regex("[+#]"), "!?"),
        san.lowercase(),
        san.take(1) + uci,
        san.take(1) + uci.take(1) + uci.substring(2, 4),
    )

    private fun pgn(seed: Int, line: GameLine) = Pgn.write(
        PgnGame(
            line = line,
            event = Pgn.event(if (seed % 2 == 1) "BOT" else "TOURNAMENT"),
            site = "https://playchess.tech/game/golden-$seed",
            startedAt = Instant.parse("2026-01-01T00:00:00Z").plus(seed.toLong(), ChronoUnit.DAYS),
            white = "W",
            black = "B \"x\"",
            end = line.end,
            timeControl = if (seed % 5 != 0) TimeControl(5_000, 2) else null,
            clocksMillis = if (seed % 3 != 0) List(line.size) { 5_000_000L - it * 7_919 } else emptyList(),
        ),
    )
}
