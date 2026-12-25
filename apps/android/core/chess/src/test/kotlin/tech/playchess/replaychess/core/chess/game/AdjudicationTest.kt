package tech.playchess.replaychess.core.chess.game

import tech.playchess.replaychess.core.chess.game.Adjudication.Reason
import tech.playchess.replaychess.core.chess.game.Adjudication.Verdict
import tech.playchess.replaychess.core.chess.rules.EndMethod
import tech.playchess.replaychess.core.chess.rules.GameEnd
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.TimeControl
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull

/** `packages/game-core/test/adjudicate.test.ts`. */
class AdjudicationTest {
    private val mate = "e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#"

    private fun claim(result: ClaimedResult, method: EndMethod, sans: String, fen: String = INITIAL_FEN) = Adjudication(
        startFen = fen,
        moves = assertNotNull(GameLine.replaySan(fen, sans.split(' '))).ucis,
        clocksMillis = emptyList(),
        timeControl = TimeControl(600, 0),
        human = Side.WHITE,
        result = result,
        method = method,
    )

    private fun accepted(claim: Adjudication): GameEnd = assertIs<Verdict.Accepted>(claim.verdict(), "$claim").end

    private fun refused(claim: Adjudication): Reason = assertIs<Verdict.Refused>(claim.verdict(), "$claim").reason

    @Test
    fun `ends that are on the board`() {
        val won = claim(ClaimedResult.WHITE, EndMethod.CHECKMATE, mate)
        assertEquals(GameEnd(EndMethod.CHECKMATE, Side.WHITE), accepted(won))
        accepted(claim(ClaimedResult.DRAW, EndMethod.STALEMATE, "Kg6 Kh8 Qf7", "6k1/8/5K2/8/8/8/5Q2/8 w - - 0 57"))
        accepted(claim(ClaimedResult.DRAW, EndMethod.THREEFOLD, "Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8"))
        accepted(claim(ClaimedResult.DRAW, EndMethod.FIFTY_MOVE, "Ra7 Rh2", "8/8/4k3/8/8/4K3/8/R6r w - - 98 120"))
        accepted(claim(ClaimedResult.DRAW, EndMethod.INSUFFICIENT_MATERIAL, "Rc2+ Kxc2", "8/8/4k3/8/8/2K5/8/2r5 b - - 0 69"))
    }

    @Test
    fun `claims that are not on the board`() {
        assertEquals(Reason.BOARD_MISMATCH, refused(claim(ClaimedResult.WHITE, EndMethod.CHECKMATE, "e4 e5 Bc4 Nc6")))
        assertEquals(Reason.WINNER_MISMATCH, refused(claim(ClaimedResult.BLACK, EndMethod.CHECKMATE, mate)))
        assertEquals(Reason.BOARD_MISMATCH, refused(claim(ClaimedResult.BLACK, EndMethod.RESIGNATION, mate)))
    }

    @Test
    fun `moves after the end and moves that are not legal`() {
        val stalemate = claim(ClaimedResult.BLACK, EndMethod.RESIGNATION, "Kg6 Kh8 Qf7", "6k1/8/5K2/8/8/8/5Q2/8 w - - 0 57")
        assertEquals(Reason.TERMINAL_BEFORE_END, refused(stalemate.copy(moves = stalemate.moves + "h8g8")))
        val illegal = claim(ClaimedResult.BLACK, EndMethod.RESIGNATION, "e4 e5").copy(moves = listOf("e2e4", "e7e5", "e1e3"))
        assertEquals(Verdict.Refused(Reason.ILLEGAL_MOVE, 3), illegal.verdict())
    }

    @Test
    fun `the player may resign and the bot may not`() {
        accepted(claim(ClaimedResult.BLACK, EndMethod.RESIGNATION, "e4 e5 Nf3"))
        assertEquals(Reason.BOT_RESIGNED, refused(claim(ClaimedResult.WHITE, EndMethod.RESIGNATION, "e4 e5 Nf3")))
    }

    @Test
    fun `losing on time`() {
        val clocks = listOf(600_000L, 600_000L, 590_000L, 580_000L)
        val flagged = claim(ClaimedResult.BLACK, EndMethod.TIMEOUT, "e4 e5 Nf3 Nc6").copy(clocksMillis = clocks, flagRemainingMillis = 0)
        assertEquals(Side.BLACK, accepted(flagged).winner)
        assertEquals(Reason.WINNER_MISMATCH, refused(flagged.copy(result = ClaimedResult.WHITE)))
        val grown = flagged.copy(timeControl = TimeControl(600, 2), clocksMillis = listOf(600_000, 600_000, 605_000, 580_000))
        assertEquals(Reason.CLOCK_INCREASE, refused(grown))
        assertEquals(Reason.CLOCK_RANGE, refused(flagged.copy(clocksMillis = listOf(600_000, 600_000, -1, 580_000))))
        assertEquals(Reason.CLOCK_LENGTH, refused(flagged.copy(clocksMillis = listOf(600_000))))
        assertEquals(Reason.TIMEOUT_CLOCK, refused(flagged.copy(flagRemainingMillis = 5_000)))
        assertEquals(Reason.UNTIMED_TIMEOUT, refused(flagged.copy(timeControl = null, clocksMillis = emptyList())))
    }

    @Test
    fun `out of time against a bare king is a draw`() {
        val fen = "7R/8/4k3/8/8/2K5/8/7r b - - 0 79"
        val draw = claim(ClaimedResult.DRAW, EndMethod.TIMEOUT_VS_INSUFFICIENT, "Rh2 Rxh2 Kd5", fen)
        accepted(draw)
        assertEquals(Reason.BOARD_MISMATCH, refused(draw.copy(result = ClaimedResult.BLACK, method = EndMethod.TIMEOUT)))
    }

    @Test
    fun `agreement needs two plies and an abort fewer`() {
        accepted(claim(ClaimedResult.DRAW, EndMethod.AGREEMENT, "e4 e5"))
        assertEquals(Reason.TOO_FEW_PLIES, refused(claim(ClaimedResult.DRAW, EndMethod.AGREEMENT, "e4")))
        accepted(claim(ClaimedResult.ABORTED, EndMethod.ABORTED, "e4"))
        assertEquals(Reason.TOO_MANY_PLIES, refused(claim(ClaimedResult.ABORTED, EndMethod.ABORTED, "e4 e5")))
        assertEquals(Reason.NOT_CLAIMABLE, refused(claim(ClaimedResult.BLACK, EndMethod.ABANDONED, "e4 e5")))
    }

    @Test
    fun `the bot runs out of time only when enough time has passed`() {
        val claim = claim(ClaimedResult.BLACK, EndMethod.TIMEOUT, "e4 e5").copy(
            clocksMillis = listOf(300_000, 300_000),
            timeControl = TimeControl(300, 0),
            human = Side.BLACK,
        )
        assertEquals(Reason.TIMEOUT_CLOCK, refused(claim))
        assertEquals(Reason.TIMEOUT_CLOCK, refused(claim.copy(elapsedMillis = 20_000)))
        assertEquals(Side.BLACK, accepted(claim.copy(elapsedMillis = 300_500)).winner)
        val humanFlag = claim(ClaimedResult.WHITE, EndMethod.TIMEOUT, "e4").copy(
            clocksMillis = listOf(300_000),
            timeControl = TimeControl(300, 0),
            human = Side.BLACK,
        )
        assertEquals(Side.WHITE, accepted(humanFlag).winner)
    }
}
