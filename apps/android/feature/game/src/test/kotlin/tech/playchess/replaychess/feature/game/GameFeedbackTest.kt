package tech.playchess.replaychess.feature.game

import org.junit.Test
import tech.playchess.replaychess.core.board.game.RcResultOutcome
import tech.playchess.replaychess.core.chess.rules.Chess
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.model.DrawOffer
import tech.playchess.replaychess.core.data.model.GameTurnPhase
import tech.playchess.replaychess.core.data.model.RematchOffer
import tech.playchess.replaychess.core.data.service.HapticCue
import tech.playchess.replaychess.core.data.service.RealtimeStatus
import tech.playchess.replaychess.core.data.service.SoundCue
import tech.playchess.replaychess.core.realtime.game.ClientGame
import tech.playchess.replaychess.core.realtime.game.GameToast
import tech.playchess.replaychess.core.realtime.game.GameToastCode
import tech.playchess.replaychess.core.realtime.game.Premove
import tech.playchess.replaychess.feature.game.copy.ResultText
import tech.playchess.replaychess.feature.game.copy.Seats
import tech.playchess.replaychess.feature.game.model.GameFeedback
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class GameFeedbackTest {
    private val moves = "e2e4 e7e5 g1f3".split(" ")

    private fun between(old: ClientGame, new: ClientGame, ended: ResultText? = null) =
        GameFeedback.between(old, new, Seats.of(new.state), ended)

    private fun game(vararg uci: String, me: Side? = Side.WHITE) = clientGame(liveState(uci.toList(), me = me))

    @Test
    fun `each kind of move has its sound`() {
        val chess = Chess(INITIAL_FEN)
        val cues = "e2e4 d7d5 e4d5 g8f6 f1b5 c7c6 g1f3 e7e6 e1g1".split(" ").map { GameFeedback.cue(chess.play(it)!!) }
        assertEquals(
            listOf(SoundCue.Move, SoundCue.Move, SoundCue.Capture, SoundCue.Move, SoundCue.Check, SoundCue.Move, SoundCue.Move, SoundCue.Move, SoundCue.Castle),
            cues,
        )
        assertEquals(SoundCue.Promote, GameFeedback.cue(Chess("8/P7/8/8/8/2k5/8/4K3 w - - 0 1").play("a7a8q")!!))
    }

    @Test
    fun `an opponent's move sounds other than mine`() {
        val mine = between(game("e2e4", "e7e5"), game("e2e4", "e7e5", "g1f3"))
        assertEquals(listOf(GameFeedback.Sound(SoundCue.Move)), mine.sounds)
        assertEquals(HapticCue.MoveLanded, mine.haptic)
        assertEquals(listOf("You: knight f3."), mine.spoken)

        val theirs = between(game("e2e4"), game("e2e4", "e7e5"))
        assertEquals(listOf(GameFeedback.Sound(SoundCue.Move, byOpponent = true)), theirs.sounds)
        assertEquals(listOf("vera_b: e5."), theirs.spoken)
    }

    @Test
    fun `their check is urgent, mine is not`() {
        val theirs = between(game("e2e4", "e7e5", "f2f4"), game("e2e4", "e7e5", "f2f4", "d8h4"))
        assertEquals(HapticCue.Check, theirs.haptic)
        assertTrue(theirs.isUrgent)
        val mine = between(game("e2e4", "e7e5", "f2f4", me = Side.BLACK), game("e2e4", "e7e5", "f2f4", "d8h4", me = Side.BLACK))
        assertEquals(HapticCue.MoveLanded, mine.haptic)
        assertTrue(!mine.isUrgent)
    }

    @Test
    fun `a snapshot after a reconnect is silent`() {
        val long = game(*"e2e4 e7e5 g1f3 b8c6 f1b5".split(" ").toTypedArray())
        assertEquals(GameFeedback(), between(game("e2e4"), long))
        assertTrue(between(game("e2e4"), game("e2e4", "e7e5").copy(animate = false)).sounds.isEmpty())
        assertEquals(GameFeedback(), between(game().copy(joined = false), game("e2e4")))
    }

    @Test
    fun `the end is one sound and one feeling`() {
        val before = game("e2e4", "e7e5")
        val after = before.copy(state = before.state.copy(phase = GameTurnPhase.Ended))
        val won = between(before, after, ResultText(RcResultOutcome.Victory, "You won", "Resignation · move 2"))
        assertEquals(listOf(GameFeedback.Sound(SoundCue.GameEnd)), won.sounds)
        assertEquals(HapticCue.GameWon, won.haptic)
        assertEquals("Game over. Victory. You won. Resignation · move 2.", won.spoken.last())
        assertEquals(HapticCue.GameLost, between(before, after, ResultText(RcResultOutcome.Defeat, "a", "b")).haptic)
        assertEquals(HapticCue.GameDrawn, between(before, after, ResultText(RcResultOutcome.Draw, "a", "b")).haptic)
    }

    @Test
    fun `a mate says the move and the end`() {
        val before = clientGame(liveState("e2e4 e7e5 d1h5 b8c6 f1c4 g8f6".split(" ")))
        val state = liveState("e2e4 e7e5 d1h5 b8c6 f1c4 g8f6 h5f7".split(" ")).copy(phase = GameTurnPhase.Ended)
        val feedback = between(before, clientGame(state), ResultText(RcResultOutcome.Victory, "You won by checkmate", "Checkmate · move 4"))
        assertEquals("You: queen takes f7, checkmate.", feedback.spoken.first())
        assertEquals(1, feedback.sounds.size)
    }

    @Test
    fun `offers knock`() {
        val game = game(*moves.toTypedArray())
        val draw = between(game, game.copy(state = game.state.copy(drawOffer = DrawOffer(Side.BLACK, 3))))
        assertEquals(listOf(GameFeedback.Sound(SoundCue.Notify)), draw.sounds)
        assertEquals(listOf("vera_b offers a draw."), draw.spoken)
        assertTrue(between(game, game.copy(state = game.state.copy(drawOffer = DrawOffer(Side.WHITE, 3)))).sounds.isEmpty())
        val rematch = between(game, game.copy(state = game.state.copy(rematch = RematchOffer(Side.BLACK, NOW + 30_000))))
        assertEquals(listOf("vera_b wants a rematch."), rematch.spoken)
    }

    @Test
    fun `an opponent who leaves and comes back`() {
        val here = game(*moves.toTypedArray())
        val away = here.copy(state = here.state.copy(players = here.state.players.copy(b = here.state.players.b.copy(online = false))))
        assertEquals(listOf("vera_b disconnected."), between(here, away).spoken)
        assertEquals(listOf(SoundCue.Notify), between(here, away).sounds.map { it.cue })
        assertEquals(listOf("vera_b reconnected."), between(away, here).spoken)
        assertTrue(between(away, here).sounds.isEmpty())
    }

    @Test
    fun `my own connection`() {
        val here = game(*moves.toTypedArray())
        val down = here.copy(connection = RealtimeStatus.Reconnecting)
        assertEquals(listOf("Connection lost. Reconnecting."), between(here, down).spoken)
        val back = here.copy(toast = GameToast(GameToastCode.Reconnected, NOW, GameToast.Params(san = "Nf6")))
        assertEquals(listOf("Back online. Nf6 was sent."), between(down, back).spoken)
    }

    @Test
    fun `game start, premove and an illegal move`() {
        val study = clientGame(liveState(phase = GameTurnPhase.Study))
        val first = clientGame(liveState(phase = GameTurnPhase.FirstMove))
        assertEquals(listOf(SoundCue.GameStart), between(study, first).sounds.map { it.cue })
        val game = game(*moves.toTypedArray())
        assertEquals(listOf(SoundCue.Premove), between(game, game.copy(premove = Premove("d2d4", "d2", "d4"))).sounds.map { it.cue })
        assertEquals(listOf(SoundCue.Illegal), between(game, game.copy(toast = GameToast(GameToastCode.Illegal, NOW))).sounds.map { it.cue })
    }

    @Test
    fun `a spectator reads but hears only the end`() {
        val old = game("e2e4", me = null)
        val moved = between(old, game("e2e4", "e7e5", me = null))
        assertTrue(moved.sounds.isEmpty())
        assertNull(moved.haptic)
        assertEquals(listOf("vera_b: e5."), moved.spoken)
        val end = between(old, old.copy(state = old.state.copy(phase = GameTurnPhase.Ended)), ResultText(RcResultOutcome.Watched, "White wins", "a vs b"))
        assertEquals(listOf(SoundCue.GameEnd), end.sounds.map { it.cue })
        assertNull(end.haptic)
    }
}
