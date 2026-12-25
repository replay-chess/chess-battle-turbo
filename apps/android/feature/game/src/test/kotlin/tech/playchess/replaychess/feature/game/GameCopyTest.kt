package tech.playchess.replaychess.feature.game

import org.junit.Test
import tech.playchess.replaychess.core.board.game.RcResultOutcome
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.data.api.ApiError
import tech.playchess.replaychess.core.data.api.ApiErrorCode
import tech.playchess.replaychess.core.data.model.EndMethod
import tech.playchess.replaychess.core.data.model.GameArena
import tech.playchess.replaychess.core.data.model.GameClocks
import tech.playchess.replaychess.core.data.model.RatingStakes
import tech.playchess.replaychess.core.data.model.TimeClass
import tech.playchess.replaychess.core.realtime.game.GameScreenState
import tech.playchess.replaychess.core.realtime.game.GameToast
import tech.playchess.replaychess.core.realtime.game.GameToastCode
import tech.playchess.replaychess.core.realtime.game.GameViewState
import tech.playchess.replaychess.core.realtime.game.viewState
import tech.playchess.replaychess.feature.game.copy.ArenaCopy
import tech.playchess.replaychess.feature.game.copy.GameCopy
import tech.playchess.replaychess.feature.game.copy.GameSpeech
import tech.playchess.replaychess.feature.game.copy.ResultText
import tech.playchess.replaychess.feature.game.copy.Seats
import tech.playchess.replaychess.feature.game.model.GameStage
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class GameCopyTest {
    private val state = liveState("e2e4 e7e5 g1f3".split(" "))
    private val seats = Seats.of(state)

    private fun message(code: GameToastCode, params: GameToast.Params = GameToast.Params.None) =
        GameCopy.message(GameToast(code, NOW, params), seats, state)

    @Test
    fun `every message has words, and no code shows through`() {
        for (code in GameToastCode.entries) {
            val text = message(code, GameToast.Params(uci = "g8f6", canOfferAtPly = 9, text = "Look at the knight."))
            assertNotNull(text, code.name)
            assertTrue(text.isNotBlank() && "null" !in text && "_" !in text.replace("vera_b", ""), "$code: $text")
        }
    }

    @Test
    fun `messages with numbers and names`() {
        assertEquals("vera_b declined the draw. You can offer again in 3 moves.", message(GameToastCode.DrawDeclined, GameToast.Params(canOfferAtPly = 8)))
        assertEquals("You can offer again in 1 move.", message(GameToastCode.DrawCooldown, GameToast.Params(canOfferAtPly = 2)))
        assertEquals("Back online. Nf6 was sent.", message(GameToastCode.Reconnected, GameToast.Params(san = "Nf6")))
        assertEquals("Back online.", message(GameToastCode.Reconnected))
        assertEquals("Premove set: Nf6. Tap the piece again to cancel.", message(GameToastCode.PremoveSet, GameToast.Params(uci = "g8f6")))
        assertEquals("vera_b accepted. Colours swapped: you play White.", message(GameToastCode.RematchAccepted))
        assertEquals("Rematch offer expired: vera_b left.", message(GameToastCode.RematchExpired, GameToast.Params(reason = "left")))
    }

    @Test
    fun `a premove has a name before it is legal`() {
        assertEquals("e5", GameCopy.premove("e7e5", INITIAL_FEN))
        assertEquals("Nf6", GameCopy.premove("g8f6", INITIAL_FEN))
        assertEquals("Qxd2", GameCopy.premove("d8d2", INITIAL_FEN))
        assertEquals("axb2", GameCopy.premove("a7b2", INITIAL_FEN))
        assertEquals("O-O", GameCopy.premove("e8g8", INITIAL_FEN))
        assertEquals("O-O-O", GameCopy.premove("e8c8", INITIAL_FEN))
    }

    @Test
    fun `every end has words for both players and for a spectator`() {
        for (method in EndMethod.entries) {
            for (side in listOf(Side.WHITE, Side.BLACK, null)) {
                for (winner in listOf(Side.WHITE, null)) {
                    val game = liveState("e2e4 e7e5 g1f3".split(" "), me = side)
                    val kind = when {
                        side == null || method == EndMethod.Aborted -> GameViewState.Result.Kind.Neutral
                        winner == null -> GameViewState.Result.Kind.Draw
                        winner == side -> GameViewState.Result.Kind.Win
                        else -> GameViewState.Result.Kind.Loss
                    }
                    val end = GameViewState.Result(kind, method, winner, 3, 2, beforeFirstMove = false, abortedBy = null, spectator = side == null)
                    val text = GameCopy.result(end, Seats.of(game), game, "2.Nf3")
                    assertTrue(text.title.isNotBlank() && text.method.isNotBlank(), "$method")
                    assertTrue("null" !in text.title + text.method, "$method: $text")
                    assertNotNull(GameCopy.endedLine(end, Seats.of(game)))
                }
            }
        }
    }

    private fun result(state: GameScreenState): ResultText {
        val game = gameIn(state)!!
        return GameCopy.result(game.viewState(NOW).result!!, Seats.of(game.state), game.state, "4.Qxf7#")
    }

    @Test
    fun `the words of the result card`() {
        assertEquals(ResultText(RcResultOutcome.Victory, "You won by checkmate", "Checkmate · move 4"), result(GameScreenState.OverCheckmateWin))
        assertEquals(ResultText(RcResultOutcome.Defeat, "knightowl_88 won by checkmate", "Checkmate · move 4"), result(GameScreenState.OverCheckmateLoss))
        assertEquals("vera_b resigned", result(GameScreenState.OverResignWin).title)
        assertEquals("You lost on time", result(GameScreenState.OverTimeoutLoss).title)
        assertEquals(ResultText(RcResultOutcome.Neutral, "Game aborted", "No first move within 30 s · not rated"), result(GameScreenState.OverAborted))
        assertEquals(
            ResultText(RcResultOutcome.Watched, "White wins by checkmate", "knightowl_88 vs vera_b · 4.Qxf7#"),
            result(GameScreenState.OverSpectator),
        )
    }

    @Test
    fun `what a resignation costs`() {
        assertEquals("vera_b wins and you lose about 9 rating points. The coach will still review it.", GameCopy.resignMessage(seats, state.copy(stakes = RatingStakes(7, -1, -9))))
        assertEquals("vera_b wins and you lose about 1 rating point.", GameCopy.resignMessage(seats, state.copy(stakes = RatingStakes(15, 7, -1)), isReviewed = false))
        assertEquals("vera_b wins and your rating stays the same.", GameCopy.resignMessage(seats, state.copy(stakes = RatingStakes(15, 7, 0)), isReviewed = false))
        assertEquals("vera_b wins.", GameCopy.resignMessage(seats, state, isReviewed = false))
        assertEquals("This game isn’t rated.", GameCopy.resignMessage(seats, state.copy(rated = false), isReviewed = false))
        assertEquals("The engine wins.", GameCopy.resignMessage(seats.copy(isBot = true), state))
    }

    @Test
    fun `the rating line`() {
        assertEquals("Blitz 1184 → 1192 (+8)", GameCopy.ratingLine(TimeClass.Blitz, 1184, 1192, 8, false))
        assertEquals("Rapid 1184 → 1175? (−9)", GameCopy.ratingLine(TimeClass.Rapid, 1184, 1175, -9, true))
        assertEquals("Bullet 1184 → 1184 (0)", GameCopy.ratingLine(TimeClass.Bullet, 1184, 1184, 0, false))
    }

    @Test
    fun `headers and the title of a game that one watches`() {
        assertEquals("Blitz 5+3 · rated", GameCopy.title(state))
        assertEquals("Watching · Blitz 5+3", GameCopy.title(liveState(me = null)))
        assertEquals("Watching · untimed", GameCopy.title(liveState(me = null).copy(tc = null, timeClass = TimeClass.Untimed)))
    }

    @Test
    fun `viewing names the move`() {
        val sans = listOf("e4", "e5", "Nf3")
        assertEquals("the start", GameCopy.viewing(0, 0, sans))
        assertEquals("2.Nf3", GameCopy.viewing(3, 0, sans))
        assertEquals("1…e5", GameCopy.viewing(2, 0, sans))
    }

    @Test
    fun `why a new game did not start`() {
        assertEquals("A new game needs a membership.", GameCopy.createError(ApiError(ApiErrorCode.SUBSCRIPTION_REQUIRED, status = 402)))
        assertTrue("offline" in GameCopy.createError(ApiError(ApiErrorCode.NETWORK)))
        assertEquals("Too many new games. Try again in 45 s.", GameCopy.createError(ApiError(ApiErrorCode.RATE_LIMITED, status = 429, retryAfterSeconds = 45)))
        assertEquals("The new game didn’t start. Try again.", GameCopy.createError(ApiError("INTERNAL", status = 500)))
    }

    @Test
    fun `what a screen reader says`() {
        assertEquals("knight takes f3, check", GameSpeech.san("Nxf3+"))
        assertEquals("e4", GameSpeech.san("e4"))
        assertEquals("e8, promotes to queen, checkmate", GameSpeech.san("e8=Q#"))
        assertEquals("castles queenside, check", GameSpeech.san("O-O-O+"))
        assertEquals("rook a1 d1", GameSpeech.san("Ra1d1"))
        assertEquals("You: e4.", GameSpeech.move("e4", Side.WHITE, seats))
        assertEquals("vera_b: e5.", GameSpeech.move("e5", Side.BLACK, seats))
        assertEquals("knightowl_88: e4.", GameSpeech.move("e4", Side.WHITE, Seats.of(liveState(me = null))))
        assertEquals(
            "Game over. Victory. You won by checkmate. Checkmate · move 4.",
            GameSpeech.ended(result(GameScreenState.OverCheckmateWin)),
        )
        assertEquals("More: Flip Board, Sound on, Board settings", GameSpeech.more(null, isSoundOn = true))
        assertEquals("More: Resign, Flip Board, Sound off, Board settings", GameSpeech.more(GameStage.Question.Resign, isSoundOn = false))
        assertEquals("More: Abort Game, Flip Board, Sound on, Board settings", GameSpeech.more(GameStage.Question.Abort, isSoundOn = true))
    }

    @Test
    fun `the line of an arena`() {
        val arena = GameArena("eve", "Christmas Eve Arena", endsAt = NOW + 1_122_000, place = 3, of = 41, points = 14)
        assertEquals("18:42 left · you’re 3rd · 14 pts", ArenaCopy.strip(arena, NOW))
        assertEquals("18:42 left · 41 players", ArenaCopy.strip(arena.copy(place = null), NOW))
        assertEquals("Arena closed · this game still counts", ArenaCopy.strip(arena, NOW + 1_122_000))
        assertEquals("1:02:05", ArenaCopy.left(3_725_000))
        assertEquals(listOf("1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "112th"), listOf(1, 2, 3, 4, 11, 12, 13, 21, 112).map(ArenaCopy::ordinal))
    }

    @Test
    fun `notes under the names`() {
        fun note(state: GameScreenState, mine: Boolean = true, isNarrow: Boolean = false): String? {
            val view = gameIn(state)!!.viewState(NOW)
            return GameCopy.note(if (mine) view.me else view.opponent, showsMaterial = true, isNarrow)?.text
        }
        assertEquals("Study · moves locked", note(GameScreenState.Study))
        assertEquals("Your move · clock not started", note(GameScreenState.Abort))
        assertEquals("Clock not started", note(GameScreenState.Abort, isNarrow = true))
        assertEquals("Thinking", note(GameScreenState.TheirMove, mine = false))
        assertEquals("Disconnected", note(GameScreenState.OpponentDisconnected, mine = false))
        assertEquals("Check", note(GameScreenState.Check))
        assertEquals("Reconnecting…", note(GameScreenState.Reconnecting))
        assertEquals("Not joined yet", note(GameScreenState.Waiting, mine = false))
        assertNull(note(GameScreenState.Loading))
    }

    @Test
    fun `leaving says what it costs`() {
        assertTrue("aborted" in GameCopy.leaveMessage(gameIn(GameScreenState.Abort)!!.state))
        assertTrue("30 seconds" in GameCopy.leaveMessage(state.copy(clocks = GameClocks(1, 1, null, NOW))))
    }
}
