package tech.playchess.replaychess.feature.coach

import org.junit.Test
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.CoachAnnotation
import tech.playchess.replaychess.core.data.model.CoachArrow
import tech.playchess.replaychess.core.data.model.CoachCheck
import tech.playchess.replaychess.core.data.model.CoachLine
import tech.playchess.replaychess.core.data.model.CoachMessage
import tech.playchess.replaychess.core.data.model.CoachMessageStatus
import tech.playchess.replaychess.core.data.model.CoachQuota
import tech.playchess.replaychess.core.data.model.CoachRole
import tech.playchess.replaychess.core.data.model.CoachSentence
import tech.playchess.replaychess.core.data.model.QuotaScope
import tech.playchess.replaychess.core.data.model.QuotaState
import tech.playchess.replaychess.feature.coach.CoachAnswer.State
import java.time.ZoneOffset
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The words of the coach, what is drawn and what is read aloud. */
class CoachWordsTest {
    private val fen = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19"

    private fun answer(text: String, vararg san: String) = CoachAnswer(
        sentences = listOf(CoachAnswer.Sentence(text, san.map { CoachCheck(it) })),
        state = State.Complete,
        annotation = CoachAnnotation(listOf(CoachArrow("f1", "f5")), listOf("f5")),
    )

    @Test
    fun `an arrow is drawn when its move is legal here and is played from here`() {
        assertEquals(1, CoachDrawing.of(answer("Take it with Rxf5.", "Rxf5"), fen)?.arrows?.size)
        assertEquals(1, CoachDrawing.of(answer("The best was 19.Rxf5 Re8.", "Rxf5", "Re8"), fen)?.arrows?.size)
        // The square stays, the arrow goes.
        assertEquals(0, CoachDrawing.of(answer("Nothing about it."), fen)?.arrows?.size)
        assertEquals(0, CoachDrawing.of(answer("Later 21.Rxf5 wins.", "Rxf5"), fen)?.arrows?.size)
        val other = answer("Take it with Rxf5.", "Rxf5").let { it.copy(annotation = it.annotation?.copy(squares = emptyList())) }
        assertNull(CoachDrawing.of(other, "4k3/8/4K3/4P3/8/8/8/8 w - - 0 1"))
        assertFalse(CoachDrawing.isPlayed("Rxf5", "19.Qd2 Rxf5 20.Bxf5", Chess(fen)))
    }

    @Test
    fun `drawings arrive in parts and have a limit`() {
        val arrows = listOf("a2" to "a4", "b3" to "b4", "e3" to "e4", "g2" to "g3", "h3" to "h4").map { (from, to) -> CoachArrow(from, to) }
        val answer = CoachAnswer(state = State.Writing)
            .with(CoachAnnotation(arrows.take(2), listOf("a4"))).with(CoachAnnotation(arrows, listOf("a4", "b4")))
        assertEquals(4, answer.annotation?.arrows?.size)
        assertEquals(listOf("a4", "b4"), answer.annotation?.squares)
    }

    @Test
    fun `what the server keeps becomes questions with answers`() {
        val question = CoachMessage("q", CoachRole.User, text = "Why?")
        val told = CoachMessage("a", status = CoachMessageStatus.Complete, sentences = listOf(CoachSentence("Checked.", true), CoachSentence("Not checked.")))
        val turns = CoachTurn.of(listOf(told, question, told.copy(ref = "b", status = CoachMessageStatus.Aborted), question.copy(ref = "q2")))
        assertEquals(listOf("a", "q", "q2"), turns.map { it.id })
        assertEquals("Checked.", turns.first().answer?.text)
        assertEquals(State.Stopped, turns[1].answer?.state)
        assertTrue(assertNotNull(turns[1].answer).canRetry)
        assertNull(turns.last().answer)
        assertIs<State.Failed>(CoachAnswer.of(told.copy(status = CoachMessageStatus.Failed)).state)
        assertFalse(CoachAnswer.of(told.copy(status = CoachMessageStatus.Failed, retryable = false)).canRetry)
        assertEquals("The coach couldn’t answer.", CoachAnswer(state = State.Failed("")).spoken)
    }

    @Test
    fun `a limit says when it ends`() {
        val quota = CoachQuota(QuotaState.Reached, QuotaScope.Day, resetsAt = "2026-12-25T00:00:00.000Z")
        val now = FakeClock.START
        assertEquals("Fair-use pause · resets 00:00 · in 5h 30m", CoachText.pause(quota, now, ZoneOffset.UTC))
        assertEquals("Fair-use pause · resets 00:00 · in 20m", CoachText.pause(quota, now + 310 * 60_000L, ZoneOffset.UTC))
        val month = quota.copy(scope = QuotaScope.Month, resetsAt = "2027-01-01T00:00:00.000Z")
        assertEquals("Fair-use pause · resets 1 Jan", CoachText.pause(month, now, ZoneOffset.UTC))
        assertEquals("You’ve reached this month’s fair-use limit for coach questions. It resets on 1 Jan.", CoachText.limit(month, ZoneOffset.UTC))
        val trial = month.copy(period = "trial", scope = QuotaScope.Trial)
        assertEquals("Fair-use pause · membership starts 1 Jan", CoachText.pause(trial, now, ZoneOffset.UTC))
        assertTrue(quota.isUsedUp && !quota.copy(state = QuotaState.Low).isUsedUp)
        assertEquals("Too many questions at once. Try again in 9 s." to "You can ask again.", CoachText.burst(9) to CoachText.burst(0))
    }

    @Test
    fun `a line has its move numbers`() {
        val line = CoachLine(fen, 19, Side.WHITE, listOf("Rxf5", "Bh2+", "Kh1"), evalText = "+2.7")
        assertEquals("19.Rxf5 Bh2+ 20.Kh1 (+2.7)", CoachText.line(line))
        assertEquals("18…Bg3 19.Rxf5", CoachText.line(CoachLine(fen, 18, Side.BLACK, listOf("Bg3", "Rxf5"))))
        assertEquals("About your recent games", CoachText.about(null))
        assertEquals("Coach’s board", CoachText.board("", canPlay = true))
        assertEquals("Position after 18…Bg3, White to move.", CoachText.board("After 18…Bg3 · White to move", canPlay = false))
    }

    @Test
    fun `moves are read aloud as words`() {
        assertEquals("Play rook takes f5 check now.", CoachVoice.spoken("Play Rxf5+ now."))
        assertEquals("castles kingside, castles queenside", CoachVoice.spoken("O-O, O-O-O"))
        assertEquals("knight b d2 or knight e5", CoachVoice.spoken("Nbd2 or Ne5"))
        assertEquals("Take first.", CoachVoice.spoken("Take first."))
    }
}
