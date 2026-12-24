package tech.playchess.replaychess.core.chess.game

import tech.playchess.replaychess.core.chess.clock.Clocks
import tech.playchess.replaychess.core.chess.rules.EndMethod
import tech.playchess.replaychess.core.chess.rules.GameEnd
import tech.playchess.replaychess.core.chess.rules.INITIAL_FEN
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.rules.TimeControl
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

private const val T = 1_700_000_000_000

/** `packages/game-core/test/local-runner.test.ts`, with the rules of `04` section 3. */
class LocalGameTest {
    private fun start(human: Side = Side.WHITE, control: TimeControl? = TimeControl(600, 0)) =
        LocalGameStart(ref = "cbot00000000000000000001", startFen = INITIAL_FEN, human = human, timeControl = control)

    private fun game(start: LocalGameStart = start()): LocalGame = assertNotNull(LocalGame.start(start, T))

    private fun ok(outcome: LocalOutcome): LocalGame = assertIs<LocalOutcome.Done>(outcome).game

    private fun reason(outcome: LocalOutcome): Refusal = assertIs<LocalOutcome.Refused>(outcome).reason

    /** Every end the runner can reach must pass the server's own check. */
    private fun complete(game: LocalGame, start: LocalGameStart = start()): CompleteBody {
        val check = assertNotNull(Adjudication.of(game, start, T + 99_000))
        val verdict = assertIs<Adjudication.Verdict.Accepted>(check.verdict(), "$check")
        assertEquals(game.result?.end, verdict.end)
        return assertNotNull(game.completeBody(T + 99_000))
    }

    @Test
    fun `the bot moves first when the player has Black`() {
        val game = game(start(human = Side.BLACK))
        assertEquals(Side.WHITE, game.bot)
        assertTrue(game.isBotTurn)
        assertEquals(Refusal.NOT_YOUR_TURN, reason(game.playHuman("e7e5", T + 10)))
        val after = ok(game.playBot("e2e4", T + 500))
        assertEquals(Side.BLACK, after.turn)
        assertTrue(after.isHumanTurn)
    }

    @Test
    fun `refusals in their order`() {
        val game = game()
        assertEquals(Refusal.ILLEGAL, reason(game.playHuman("e2e5", T)))
        assertEquals(Refusal.ILLEGAL, reason(game.playHuman("castle", T)))
        val promotion = game(start().copy(startFen = "7k/P7/8/8/8/8/8/K7 w - - 0 1"))
        assertEquals(Refusal.PROMOTION_REQUIRED, reason(promotion.playHuman("a7a8", T)))
        assertEquals("a8=N", assertIs<LocalOutcome.Done>(promotion.playHuman("a7a8n", T)).move?.san)
        assertEquals(Refusal.ENDED, reason(ok(game.resign(T)).playHuman("e2e4", T)))
    }

    @Test
    fun `the clocks start after two plies`() {
        var game = ok(game().playHuman("e2e4", T + 5_000))
        assertEquals(600_000L to null, game.clocks.white to game.clocks.running)
        assertNull(game.nextTickAt)
        game = ok(game.playBot("e7e5", T + 6_000))
        assertEquals(Side.WHITE to T + 6_000, game.clocks.running to game.clocks.at)
        assertEquals(T + 606_020, game.nextTickAt)
        game = ok(game.playHuman("g1f3", T + 16_000))
        assertEquals(590_000, game.clocks.white)
        assertEquals(listOf(600_000L, 600_000L, 590_000L), game.clocksMillis)
        assertEquals(3, game.rev)
        assertEquals(598_000, game.botMillis(T + 18_000))
    }

    @Test
    fun `the increment comes after the move`() {
        val control = TimeControl(180, 2)
        var game = game(start(control = control))
        game = ok(game.playHuman("e2e4", T))
        game = ok(game.playBot("e7e5", T))
        game = ok(game.playHuman("g1f3", T + 5_000))
        assertEquals(177_000, game.clocks.white)
    }

    @Test
    fun `undo takes back two plies on your turn and one while the bot thinks`() {
        var game = ok(game().playHuman("e2e4", T + 1_000))
        game = ok(game.playBot("e7e5", T + 2_000))
        game = ok(game.playHuman("g1f3", T + 12_000))
        game = ok(game.playBot("b8c6", T + 14_000))
        val two = assertNotNull(game.undo(T + 20_000))
        assertEquals(listOf("Nf3", "Nc6"), two.moves.map { it.san })
        assertEquals(3, two.firstPly)
        assertEquals("Took back 2.Nf3 and 2…Nc6.", two.text)
        assertEquals(listOf("e2e4", "e7e5"), two.game.line.ucis)
        assertEquals(Clocks(600_000, 600_000, Side.WHITE, T + 20_000), two.game.clocks)
        assertEquals(Assists(undos = 1), two.game.assists)
        assertEquals(game.rev + 1, two.game.rev)

        val thinking = ok(two.game.playHuman("d2d4", T + 25_000))
        val one = assertNotNull(thinking.undo(T + 26_000, isBotThinking = true))
        assertEquals(listOf("d4"), one.moves.map { it.san })
        assertEquals(listOf("e2e4", "e7e5"), one.game.line.ucis)
        assertNull(game().undo(T), "nothing to take back")
        assertNull(ok(game(start(human = Side.BLACK)).playBot("e2e4", T)).undo(T), "the bot's opening move stays")
        assertNull(ok(game.resign(T)).undo(T), "not after the end")
        assertNull(assertNotNull(ok(ok(game().playHuman("e2e4", T)).playBot("e7e5", T)).undo(T)).game.clocks.running)
    }

    @Test
    fun `mate, resignation, abort and agreement`() {
        var game = game()
        listOf("e2e4", "e7e5", "f1c4", "b8c6", "d1h5", "g8f6", "h5f7").forEachIndexed { index, uci ->
            val now = T + index * 1_000
            game = ok(if (index % 2 == 0) game.playHuman(uci, now) else game.playBot(uci, now))
        }
        assertEquals(GameEnd(EndMethod.CHECKMATE, Side.WHITE), game.result?.end)
        assertEquals(7, game.result?.ply)
        assertEquals(ClaimedResult.WHITE to EndMethod.CHECKMATE, complete(game).let { it.result to it.method })

        val resigned = ok(ok(game().playHuman("e2e4", T)).resign(T + 1))
        assertEquals(ClaimedResult.BLACK, complete(resigned).result)

        val aborted = ok(game().abort(T))
        assertEquals(ClaimedResult.ABORTED, complete(aborted).result)
        val two = ok(ok(game().playHuman("e2e4", T)).playBot("e7e5", T + 1))
        assertEquals(Refusal.NOT_ALLOWED, reason(two.abort(T + 2)))
        assertEquals(EndMethod.AGREEMENT, complete(ok(two.answerDraw(accepted = true, T + 3))).method)
    }

    @Test
    fun `a refused draw offer waits four plies, a move takes the offer back`() {
        var game = ok(ok(game().playHuman("e2e4", T)).playBot("e7e5", T))
        assertFalse(game().canOfferDraw)
        game = ok(game.offerDraw())
        assertEquals(2, game.drawOfferPly)
        assertEquals(Refusal.NOT_ALLOWED, reason(game.offerDraw()))
        assertNull(ok(game.playHuman("g1f3", T)).drawOfferPly)
        val refused = ok(game.answerDraw(accepted = false, T))
        assertEquals(6, refused.canOfferAtPly)
        assertFalse(refused.canOfferDraw)
        var later = refused
        listOf("g1f3", "b8c6", "f1c4", "g8f6").forEachIndexed { index, uci ->
            later = ok(if (index % 2 == 0) later.playHuman(uci, T) else later.playBot(uci, T))
        }
        assertTrue(later.canOfferDraw)
    }

    @Test
    fun `complete carries both clocks as the game ended`() {
        val control = TimeControl(900, 0)
        var game = ok(game(start(control = control)).playHuman("e2e4", T + 1_000))
        game = ok(game.playBot("e7e5", T + 2_000))
        val body = assertNotNull(ok(game.resign(T + 29_000)).completeBody(T + 29_000))
        assertEquals(FinalClocks(873_000, 900_000), body.finalClocksMs)
        val untimed = ok(ok(game(start(control = null)).playHuman("e2e4", T)).resign(T + 1))
        val without = assertNotNull(untimed.completeBody(T + 1))
        assertNull(without.finalClocksMs)
        assertEquals(emptyList(), without.clocksMs)
        assertNull(game.completeBody(T), "not while the game runs")
    }

    @Test
    fun `the flag falls on a tick, and never while the app is hidden`() {
        val control = TimeControl(60, 0)
        var game = ok(game(start(control = control)).playHuman("e2e4", T))
        game = ok(game.playBot("e7e5", T + 1_000)).hide(T + 2_000)
        assertNull(game.nextTickAt)
        assertSame(game, game.tick(T + 500_000))
        game = game.show(T + 32_000)
        assertFalse(game.tick(T + 31_000 + 59_000).hasEnded)
        val flagged = game.tick(T + 31_000 + 60_001)
        assertEquals(GameEnd(EndMethod.TIMEOUT, Side.BLACK), flagged.result?.end)
        assertEquals(0, flagged.clocks.white)
        assertEquals(EndMethod.TIMEOUT, complete(flagged, start(control = control)).method)

        val late = assertIs<LocalOutcome.Done>(game.playHuman("g1f3", T + 200_000))
        assertNull(late.move, "a move after the flag is not played")
        assertEquals(EndMethod.TIMEOUT, late.game.result?.method)
    }

    @Test
    fun `the bot's clock stands still while the app is hidden, too`() {
        var game = ok(game().playHuman("e2e4", T))
        game = ok(game.playBot("e7e5", T))
        game = ok(game.playHuman("g1f3", T + 1_000)).hide(T + 3_000)
        assertFalse(game.isBotTurn)
        assertEquals(598_000, game.botMillis(T + 60_000))
        game = game.show(T + 60_000)
        assertTrue(game.isBotTurn)
        assertEquals(597_000, ok(game.playBot("b8c6", T + 61_000)).clocks.black)
    }

    @Test
    fun `a resumed game keeps the time spent on the turn`() {
        val start = start(control = TimeControl(180, 0))
        var game = ok(game(start).playHuman("e2e4", T + 1_000))
        game = ok(game.playBot("e7e5", T + 2_000))
        game = ok(game.playHuman("g1f3", T + 5_000))
        game = ok(game.playBot("b8c6", T + 6_000))
        val atMove = game.clocks.white
        val hiddenAt = T + 15_000
        val journal = assertNotNull(BotJournal.decode(game.hide(hiddenAt).journal(hiddenAt).encode()))
        assertEquals(BotJournal.Running(Side.WHITE, 4, atMove - 9_000), journal.running)
        val resumed = assertNotNull(LocalGame.resume(start, journal, T + 35_000))
        assertEquals(Side.WHITE, resumed.clocks.running)
        assertEquals(atMove - 9_000, resumed.clocks.white)
        val stale = journal.copy(running = BotJournal.Running(Side.WHITE, 2, 1_000))
        assertEquals(atMove, LocalGame.resume(start, stale, T + 35_000)?.clocks?.white)
        assertEquals(atMove, LocalGame.resume(start, journal.copy(running = null), T + 35_000)?.clocks?.white)
        val undone = assertNotNull(resumed.undo(T + 36_000)).game
        assertEquals(180_000, undone.clocks.white, "undo goes back to the clock before the move")
    }

    @Test
    fun `the journal comes back as it was, and damage reads as no journal`() {
        var game = ok(game().playHuman("e2e4", T + 1_000))
        game = ok(game.playBot("e7e5", T + 2_000)).hintShown(1)
        val journal = game.journal(T + 3_000)
        assertEquals("rc:bot:cbot1", BotJournal.key("cbot1"))
        assertEquals(journal, BotJournal.decode(journal.encode()))
        assertNull(BotJournal.decode("{bad"))
        assertNull(BotJournal.decode(null))
        assertNull(BotJournal.decode("[]"))
        assertNull(BotJournal.decode(journal.encode().replace("e7e5", "e7e9")))
        assertNull(BotJournal.decode(journal.encode().replace("\"rev\":3", "\"rev\":-1")))
        assertNull(BotJournal.decode(journal.encode().replace("\"v\":1", "\"v\":2")))
        val oddClock = BotJournal.decode(journal.encode().replace("\"side\":\"w\"", "\"side\":\"x\""))
        assertEquals(journal.copy(running = null), oddClock)

        val resumed = assertNotNull(LocalGame.resume(start(), journal, T + 10_000))
        assertEquals(listOf("e2e4", "e7e5"), resumed.line.ucis)
        assertEquals(journal.rev to Assists(hints = 1), resumed.rev to resumed.assists)
        assertEquals(Side.WHITE to T + 10_000, resumed.clocks.running to resumed.clocks.at)
        val undone = assertNotNull(ok(resumed.playHuman("g1f3", T + 11_000)).undo(T + 12_000)).game
        assertTrue(undone.rev > resumed.rev)
        assertEquals(undone.rev, undone.checkpointBody().rev)
        assertNull(LocalGame.resume(start(), journal.copy(moves = listOf("e2e4", "e2e4")), T))
    }

    @Test
    fun `a journal in the web's own words`() {
        val text = """{"v":1,"rev":3,"moves":["e2e4","e7e5"],"clocksMs":[600000,600000],"startedAt":1,""" +
            """"assists":{"hints":1,"undos":0},"updatedAt":2,"running":{"side":"w","ply":2,"ms":599000}}"""
        val journal = assertNotNull(BotJournal.decode(text))
        assertEquals(BotJournal.Running(Side.WHITE, 2, 599_000), journal.running)
        val body = assertNotNull(ok(game().resign(T)).completeBody(T))
        val ended = assertNotNull(BotJournal.decode(journal.copy(running = null, pendingComplete = body).encode()))
        assertEquals("resignation" to ClaimedResult.BLACK, ended.pendingComplete?.let { it.method.wire to it.result })
    }

    @Test
    fun `which one is newer, the journal or the server`() {
        val game = ok(ok(game().playHuman("e2e4", T)).playBot("e7e5", T))
        val journal = game.journal(T)
        assertTrue(journal.isNewerThan(1))
        assertTrue(journal.isNewerThan(2), "the same rev: the journal knows the running clock")
        assertFalse(journal.copy(running = null).isNewerThan(2))
        assertFalse(journal.isNewerThan(3))
        val resigned = ok(game.resign(T + 1))
        assertEquals(game.rev, resigned.rev, "an end does not change rev")
        val ended = resigned.journal(T + 1)
        assertNull(ended.running)
        assertTrue(ended.isNewerThan(2))
        assertFalse(ended.isNewerThan(3))
    }

    @Test
    fun `a game that ended before the server knew resumes as ended`() {
        val game = ok(ok(game().playHuman("e2e4", T)).playBot("e7e5", T + 1_000))
        val journal = ok(game.resign(T + 9_000)).journal(T + 9_000)
        val resumed = assertNotNull(LocalGame.resume(start(), journal, T + 50_000))
        assertEquals(GameEnd(EndMethod.RESIGNATION, Side.BLACK), resumed.result?.end)
        assertEquals(592_000L to 600_000L, resumed.clocks.white to resumed.clocks.black)
        assertEquals(journal.pendingComplete, resumed.completeBody(T + 9_000))
    }

    @Test
    fun `the study phase of a legend game`() {
        val start = start().copy(startFen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3", studyMillis = 30_000)
        val game = game(start)
        assertEquals(LocalPhase.STUDY, game.phase)
        assertEquals(T + 30_000, game.nextTickAt)
        assertEquals(Refusal.STUDY, reason(game.playHuman("f1b5", T)))
        assertFalse(game.isHumanTurn)
        assertEquals(LocalPhase.STUDY, game.tick(T + 29_999).phase)
        assertEquals(LocalPhase.PLAYING, game.tick(T + 30_000).phase)
        val played = ok(game.endStudy().playHuman("f1b5", T + 5))
        assertEquals(LocalPhase.PLAYING, LocalGame.resume(start, played.journal(T + 6), T + 7)?.phase)
        assertEquals(LocalPhase.STUDY, LocalGame.resume(start, game.journal(T + 6), T + 7)?.phase)
    }

    @Test
    fun `a game the server knows more of than this phone`() {
        val start = start().copy(
            moves = listOf("e2e4", "e7e5", "g1f3", "b8c6"),
            clocksMillis = listOf(600_000, 600_000, 580_000, 570_000),
            clocks = Clocks(580_000, 570_000, Side.WHITE, 5),
            rev = 4,
        )
        val game = game(start)
        assertEquals(Clocks(580_000, 570_000, Side.WHITE, T), game.clocks)
        val undone = assertNotNull(game.undo(T + 1)).game
        assertEquals(600_000L to 600_000L, undone.clocks.white to undone.clocks.black)
        assertEquals(5, undone.rev)
        assertNull(LocalGame.start(start.copy(moves = listOf("e2e5")), T))
    }

    @Test
    fun `numbers in the undo text`() {
        assertEquals("11.Bxb5+", MoveText.numbered(21, "Bxb5+"))
        assertEquals("11…Nbd7", MoveText.numbered(22, "Nbd7"))
        assertEquals("Took back 11.Bxb5+ and 11…Nbd7.", MoveText.tookBack(listOf("Bxb5+", "Nbd7"), 21))
        assertEquals("Took back your last move.", MoveText.tookBack(emptyList(), 1))
    }
}
