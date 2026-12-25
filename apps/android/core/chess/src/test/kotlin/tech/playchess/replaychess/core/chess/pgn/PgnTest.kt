package tech.playchess.replaychess.core.chess.pgn

import tech.playchess.replaychess.core.chess.Fixtures
import tech.playchess.replaychess.core.chess.PgnReader
import tech.playchess.replaychess.core.chess.rules.EndMethod
import tech.playchess.replaychess.core.chess.rules.GameEnd
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.TimeControl
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** `packages/game-core/test/pgn.test.ts`. */
class PgnTest {
    private val opera = (
        "e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 " +
            "Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#"
        ).split(' ')
    private val line = assertNotNull(GameLine.replaySan(INITIAL_FEN, opera))
    private val game = PgnGame(
        line = line,
        event = Pgn.event("FRIEND"),
        site = "https://playchess.tech/game/cm3k8r2p0000qwerty1234567",
        startedAt = Instant.parse("2026-11-20T18:00:00Z"),
        white = "knightowl_88",
        black = "martin_k",
        end = GameEnd(EndMethod.CHECKMATE, Side.WHITE),
        timeControl = TimeControl(300, 3),
        clocksMillis = List(opera.size) { 300_000L - it * 1_234 },
    )

    @Test
    fun `a whole game with clocks`() {
        val pgn = Pgn.write(game)
        val back = PgnReader(pgn)
        assertEquals(opera, back.sans)
        assertEquals(line.fen, back.line.fen)
        assertEquals("1-0", back.tags["Result"])
        assertEquals("300+3", back.tags["TimeControl"])
        assertEquals("Normal", back.tags["Termination"])
        assertEquals("Replay Chess · Friend game", back.tags["Event"])
        assertEquals("https://playchess.tech/game/cm3k8r2p0000qwerty1234567", back.tags["Site"])
        assertEquals("2026.11.20", back.tags["Date"])
        assertFalse("SetUp" in back.tags)
        val flat = pgn.replace(Regex("\\s+"), " ")
        assertContains(flat, "1. e4 {[%clk 0:05:00.0]} 1... e5 {[%clk 0:04:58.7]}")
        assertTrue(flat.endsWith("]} 1-0 "))
        assertFalse(".\n" in pgn)
        assertTrue(pgn.lines().all { it.length <= 80 || it.startsWith("[") })
    }

    @Test
    fun `clock comments`() {
        assertEquals("0:04:58.3", Pgn.clockComment(298_300))
        assertEquals("0:04:58.3", Pgn.clockComment(298_399))
        assertEquals("1:02:05.4", Pgn.clockComment(3_725_400))
        assertEquals("0:00:00.0", Pgn.clockComment(0))
    }

    @Test
    fun `a start with Black to move`() {
        val fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 3 10"
        val line = assertNotNull(GameLine.replaySan(fen, listOf("Nf6", "Nc3", "Bc5")))
        val resigned = game.copy(line = line, clocksMillis = emptyList(), end = GameEnd(EndMethod.RESIGNATION, Side.BLACK))
        val pgn = Pgn.write(resigned)
        assertContains(pgn, "[SetUp \"1\"]\n[FEN \"r1bqkbnr")
        assertTrue(pgn.endsWith("\n10... Nf6 11. Nc3 Bc5 0-1\n"))
        val running = Pgn.write(resigned.copy(clocksMillis = listOf(290_000, 280_000, 270_000), end = null))
        assertContains(
            running.replace(Regex("\\s+"), " "),
            "10... Nf6 {[%clk 0:04:50.0]} 11. Nc3 {[%clk 0:04:40.0]} 11... Bc5 {[%clk 0:04:30.0]} *",
        )
    }

    @Test
    fun `tags that depend on the game`() {
        assertEquals("Time forfeit", Pgn.termination(EndMethod.TIMEOUT))
        assertEquals("Time forfeit", Pgn.termination(EndMethod.TIMEOUT_VS_INSUFFICIENT))
        assertEquals("Abandoned", Pgn.termination(EndMethod.ABANDONED))
        assertEquals("Normal", Pgn.termination(EndMethod.AGREEMENT))
        val drawn = Pgn.write(
            game.copy(end = GameEnd(EndMethod.AGREEMENT, null), eco = "C41", opening = "Philidor Defense", whiteElo = 1_184),
        )
        assertContains(drawn, "[Result \"1/2-1/2\"]")
        assertContains(drawn, "[ECO \"C41\"]\n[Opening \"Philidor Defense\"]\n[WhiteElo \"1184\"]")
        assertFalse("BlackElo" in drawn)
        val untimed = Pgn.write(game.copy(event = Pgn.event("BOT"), timeControl = null, end = null, white = "a \"b\" \\"))
        assertContains(untimed, "[TimeControl \"-\"]")
        assertContains(untimed, "[Event \"Replay Chess · Bot game\"]")
        assertContains(untimed, "[White \"a \\\"b\\\" \\\\\"]")
        assertFalse("Termination" in untimed)
    }

    @Test
    fun `every PGN of the rules comes back`() {
        for (file in checkNotNull(Fixtures.file("packages/chess-fixtures/pgn/rules").listFiles { file -> file.extension == "pgn" })) {
            val line = PgnReader(file.readText()).line
            val back = PgnReader(Pgn.write(game.copy(line = line, clocksMillis = List(line.size) { 60_000L - it * 100 }, end = line.end)))
            assertEquals(line, back.line, file.name)
        }
    }
}
