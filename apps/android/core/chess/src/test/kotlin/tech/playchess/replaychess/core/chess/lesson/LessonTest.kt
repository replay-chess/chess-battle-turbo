package tech.playchess.replaychess.core.chess.lesson

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.chess.Fixtures
import tech.playchess.replaychess.core.chess.Golden
import tech.playchess.replaychess.core.chess.child
import tech.playchess.replaychess.core.chess.childOrNull
import tech.playchess.replaychess.core.chess.int
import tech.playchess.replaychess.core.chess.objects
import tech.playchess.replaychess.core.chess.rules.GameLine
import tech.playchess.replaychess.core.chess.rules.Side
import tech.playchess.replaychess.core.chess.string
import tech.playchess.replaychess.core.chess.stringOrNull
import tech.playchess.replaychess.core.chess.strings
import java.util.Locale
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** `packages/chess-training/src/lesson/{machine,stars,sentence}.test.ts` and `lesson-player.test.ts`, on the Opera Game. */
@OptIn(ExperimentalCoroutinesApi::class)
class LessonTest {
    private val golden = Golden.json("lesson.json").jsonObject
    private val opera = script(golden.child("lesson"))
    private val fixture = Fixtures.fixture("learn/opera-game.json").jsonObject

    private fun script(json: JsonObject) = LessonScript(
        legend = json.child("legend").string("short"),
        side = checkNotNull(Side.ofWire(json.string("legendColor"))),
        startPly = json.int("startPly"),
        endPly = json.int("endPly"),
        startFen = json.string("startFen"),
        steps = json.objects("steps").map { step ->
            LessonScript.Step(
                ply = step.int("ply"),
                san = step.string("san"),
                uci = step.string("uci"),
                fen = step.string("fen"),
                narration = step.stringOrNull("narration"),
                checkpoint = step.childOrNull("checkpoint")?.let {
                    LessonScript.Checkpoint(
                        it.string("prompt"), it.string("hint"), it.string("correctText"), it.string("badge"), it.strings("alsoAccept"),
                    )
                },
            )
        },
        intro = json.string("intro"),
        outro = json.string("outro"),
        contentVersion = json.int("contentVersion"),
    )

    private fun start(resume: LessonResume? = null, speed: LessonSpeed = LessonSpeed.NORMAL) =
        LessonRun.start(opera, "run-1", NOW, resume, speed)

    private fun LessonRun.ticks(count: Int, now: Long = NOW) = (1..count).fold(this) { run, _ -> run.tick(now) }

    private fun LessonRun.nexts(count: Int) = (1..count).fold(this) { run, _ -> run.next(NOW) }

    private fun atFirstQuestion() = start().play().ticks(7)

    private fun LessonRun.moveNow(uci: String) = move(uci, NOW)

    // Every state of the web's player after the same random clicks

    @Test
    fun `random clicks give what the web shows`() {
        val runs = golden.objects("runs")
        assertEquals(80, runs.size)
        runs.forEachIndexed { seed, expected ->
            val resume = when (val ply = expected.stringOrNull("resume")) {
                "none" -> null
                else -> LessonResume(ply?.toInt())
            }
            var run = LessonRun.start(opera, "run-$seed", 1_000_000, resume)
            val lines = mutableListOf(line(run))
            for (action in expected.strings("actions")) {
                val (at, name) = action.split(' ')
                run = act(run, at.toLong(), name, action.split(' ').getOrElse(2) { "" })
                lines += line(run)
            }
            assertEquals(expected.string("end"), "${run.phase.name.lowercase()} ${run.ply}", "run $seed")
            assertEquals(expected.string("answers"), Golden.hash(lines), "run $seed")
        }
    }

    private fun act(run: LessonRun, now: Long, name: String, argument: String): LessonRun = when (name) {
        "MOVE" -> run.move(argument, now)
        "TICK" -> run.tick(now)
        "NEXT" -> run.next(now)
        "PLAY" -> run.play()
        "HINT" -> run.hint()
        "SHOW" -> run.show(now)
        "PREV" -> run.previous()
        "PAUSE" -> run.pause()
        "STORY" -> run.toggleStory()
        "CLOSE_STORY" -> run.closeStory()
        "SPEED" -> run.withSpeed(run.speed.next)
        "RESTORE" -> run.restoreHints(argument.split(',').map(String::toInt))
        "RESTART" -> run.restart(argument, now)
        else -> error(name)
    }

    private fun line(run: LessonRun): String {
        val view = run.view
        val via = when (run.answer) {
            AnswerKind.MOVE -> "move"
            AnswerKind.ALSO_STRONG -> "also"
            AnswerKind.SHOWN -> "shown"
            null -> null
        }
        return listOf(
            run.runId, run.ply, run.phase.name.lowercase(), run.isPlaying,
            run.speed.factor.toString().removeSuffix(".0"), run.isStoryOpen, run.isHintShown, run.hintedPlies.joinToString(","),
            run.wrongs, run.wrong?.let { it.uci + it.san } ?: "-", via?.let { "${run.ply}$it" } ?: "-",
            run.results.toSortedMap().entries.joinToString(",") { "${it.key}=${it.value.wire}" },
            run.counts.hints, run.counts.shown, run.counts.firstTry, run.isCompleted, run.signals.size, json(run.signals.last()),
            view.fen, view.lastMove?.let { "${it.first}${it.second}" } ?: "-", view.mover?.wire ?: "-",
            view.text, view.isAnnounced, view.badge?.let { "${it.square}${it.quality}" } ?: "-",
            view.rings.joinToString(",") { "${it.square}${it.kind.name.lowercase()}" },
            view.challenge.label, view.challenge.description, view.challenge.marks.joinToString(",") { it.name.lowercase() },
            view.stars, view.starsLine, view.doneLine ?: "-", view.boardLabel,
            view.action.name.lowercase(), view.actionLabel, view.showMoveLabel, view.canGoBack, view.canGoOn, view.canHint,
            String.format(Locale.ROOT, "%.4f", view.progress), LessonText.summary(run.results, run.script),
        ).joinToString("|")
    }

    private fun json(signal: LessonSignal): String = when (signal) {
        is LessonSignal.Start -> """{"type":"start","resume":${signal.isResume},"contentVersion":${signal.contentVersion},"seq":${signal.seq}}"""
        is LessonSignal.Checkpoint -> """{"type":"checkpoint","ply":${signal.ply},"result":"${signal.outcome.wire}","seq":${signal.seq}}"""
        is LessonSignal.Position -> """{"type":"position","ply":${signal.ply},"seq":${signal.seq}}"""
        is LessonSignal.Complete ->
            """{"type":"complete","hints":${signal.counts.hints},"shown":${signal.counts.shown},""" +
                """"firstTry":${signal.counts.firstTry},"durationMs":${signal.durationMillis},"seq":${signal.seq}}"""
    }

    // The script

    @Test
    fun `the Opera Game`() {
        assertEquals(fixture.string("fenAtPly18"), opera.startFen)
        assertEquals(fixture.string("finalFen"), opera.fenAt(33))
        val lesson = fixture.child("lesson")
        assertEquals(listOf(lesson.int("startPly"), lesson.int("endPly"), lesson.int("steps")), listOf(opera.startPly, opera.endPly, opera.steps.size))
        assertEquals(fixture.strings("ucis").subList(18, 33), opera.steps.map { it.uci })
        assertEquals(
            lesson.objects("checkpoints").map { Triple(it.int("ply"), it.string("san"), it.string("badge")) },
            opera.steps.mapNotNull { step -> step.checkpoint?.let { Triple(step.ply, step.san, it.badge) } },
        )
        assertEquals(listOf(25, 31, 33), opera.checkpointPlies)
        val line = assertNotNull(GameLine.replay(opera.startFen, opera.steps.map { it.uci }).lineOrNull)
        assertEquals(opera.steps.map { it.fen }, line.fens().drop(1))
        // The build of the lessons refuses a question on the other side's ply.
        val wrong = Fixtures.fixture("learn/negative.json").jsonObject.child("lessonCheckpointOnOpponentPly").int("ply")
        assertTrue(Side.ofPly(wrong - 1) != opera.side && opera.checkpointPlies.all { Side.ofPly(it - 1) == opera.side })
    }

    @Test
    fun `a new run waits at the start`() {
        val run = start()
        assertEquals(listOf(18, LessonPhase.WATCH, false), listOf(run.ply, run.phase, run.isPlaying))
        assertEquals(listOf(LessonSignal.Start(1, isResume = false, contentVersion = 3)), run.signals)
        val view = run.view
        assertEquals(opera.intro, view.text)
        assertEquals("Play Lesson", view.actionLabel)
        assertEquals(opera.startFen, view.fen)
        assertNull(view.lastMove)
        assertNull(view.mover)
        assertEquals("Challenge 1 / 3", view.challenge.label)
        assertEquals("3 of 3 stars so far", view.starsLine)
    }

    // Watching

    @Test
    fun `the moves play until the first question`() {
        var run = start().play()
        assertEquals("Pause", run.view.actionLabel)
        run = run.tick(NOW)
        assertEquals(19, run.ply)
        assertEquals("c3 b5", run.view.lastMove?.let { "${it.first} ${it.second}" })
        assertEquals("Lesson board. After 10.Nxb5", run.view.boardLabel)
        assertFalse(run.view.isAnnounced)
        run = run.pause()
        assertEquals("Resume", run.view.actionLabel)
        assertTrue(run.view.isAnnounced)
        assertSame(run, run.tick(NOW))

        val question = atFirstQuestion()
        assertEquals(listOf(24, LessonPhase.GUESS, false), listOf(question.ply, question.phase, question.isPlaying))
        assertEquals("Your turn. Black has guarded d7 twice. What did Morphy play?", question.view.text)
        assertEquals(Side.WHITE, question.view.mover)
        assertEquals("Play Morphy's Move on the Board", question.view.actionLabel)
        assertEquals("Show Me Morphy's Move", question.view.showMoveLabel)
        assertEquals("Challenge 1 of 3", question.view.challenge.description)
        assertFalse(question.view.canGoOn)
        assertSame(question, question.play())
        assertSame(question, question.next(NOW))
    }

    // Guessing

    @Test
    fun `wrong tries cost no star`() {
        var run = atFirstQuestion().moveNow("b3b4")
        assertEquals("Not Morphy's move: Qb4. Count the attackers and defenders of d7. Can you remove one?", run.view.text)
        assertEquals("b3 WRONG, b4 WRONG", run.view.rings.joinToString { "${it.square} ${it.kind}" })
        run = run.moveNow("g5f6")
        assertEquals(LessonPhase.WRONG to 2, run.phase to run.wrongs)
        run = run.moveNow("d1d7")
        assertEquals(listOf(LessonPhase.ANSWERED, 25, true), listOf(run.phase, run.ply, run.isPlaying))
        assertEquals(mapOf(25 to CheckpointOutcome.AFTER_WRONG), run.results)
        assertEquals("Correct 25.", run.view.text)
        assertEquals("d7 best", run.view.badge?.let { "${it.square} ${it.quality}" })
        assertEquals(3, run.view.stars)
        val seq = run.signals.size
        assertEquals(
            listOf(LessonSignal.Checkpoint(seq - 1, 25, CheckpointOutcome.AFTER_WRONG), LessonSignal.Position(seq, 25)),
            run.signals.takeLast(2),
        )
    }

    @Test
    fun `moves that are not possible change nothing`() {
        val question = atFirstQuestion()
        listOf("d1d8", "e8e7", "zz").forEach { assertSame(question, question.moveNow(it), it) }
        val watching = start()
        assertSame(watching, watching.moveNow("c3b5"))
    }

    @Test
    fun `another strong move counts and the legend's move is played`() {
        val run = atFirstQuestion().moveNow("b5d7")
        assertEquals(LessonPhase.ANSWERED to opera.fenAt(25), run.phase to run.view.fen)
        assertEquals(mapOf(25 to CheckpointOutcome.FIRST_TRY), run.results)
        assertEquals("Also strong. Morphy played Rxd7. Correct 25.", run.view.text)
    }

    @Test
    fun `one hint for each question`() {
        var run = atFirstQuestion().hint()
        assertEquals("d1 HINT", run.view.rings.joinToString { "${it.square} ${it.kind}" })
        assertFalse(run.view.canHint)
        assertSame(run, run.hint())
        run = run.moveNow("b3b4").moveNow("d1d7")
        assertEquals(mapOf(25 to CheckpointOutcome.HINT), run.results)
        assertEquals("2 of 3 stars so far", run.view.starsLine)
        run = run.ticks(6)
        assertEquals(LessonPhase.GUESS to 30, run.phase to run.ply)
        assertTrue(run.view.canHint)
    }

    @Test
    fun `the coach shows the move`() {
        val run = atFirstQuestion().hint().show(NOW)
        assertEquals(listOf(LessonPhase.ANSWERED, 25, true), listOf(run.phase, run.ply, run.isPlaying))
        assertEquals(LessonCounts(hints = 0, shown = 1, firstTry = 0), run.counts)
        assertEquals(2, run.view.stars)
    }

    @Test
    fun `a hint stays used when the player goes back and forth`() {
        var run = atFirstQuestion().hint().previous()
        assertEquals(listOf(LessonPhase.WATCH, 23, false), listOf(run.phase, run.ply, run.isHintShown))
        run = run.nexts(2)
        assertEquals(listOf(LessonPhase.GUESS, 24, true), listOf(run.phase, run.ply, run.isHintShown))
        assertEquals(mapOf(25 to CheckpointOutcome.HINT), run.moveNow("d1d7").results)
    }

    // To the end

    @Test
    fun `the whole lesson`() {
        var run = atFirstQuestion().moveNow("d1d7").ticks(6).hint().moveNow("b3b8")
        assertEquals("b8 brilliant", run.view.badge?.let { "${it.square} ${it.quality}" })
        run = run.ticks(2)
        assertEquals(LessonPhase.GUESS to 32, run.phase to run.ply)
        run = run.move("d1d8", NOW + 95_000)
        assertEquals(listOf(LessonPhase.DONE, 33, false), listOf(run.phase, run.ply, run.isPlaying))
        assertEquals(opera.outro, run.view.text)
        assertEquals("Lesson finished · 2 of 3 stars", run.view.doneLine)
        assertEquals("Finish Lesson", run.view.actionLabel)
        assertEquals(1.0, run.view.progress)
        assertEquals(LessonSignal.Complete(run.signals.size, LessonCounts(hints = 1, shown = 0, firstTry = 2), 95_000), run.signals.last())
        assertEquals((1..run.signals.size).toList(), run.signals.map { it.seq })

        // Going back and finishing again keeps the first results.
        val again = run.previous().also {
            assertEquals(LessonPhase.WATCH to 32, it.phase to it.ply)
            assertNull(it.view.doneLine)
        }.next(NOW).show(NOW)
        assertEquals(LessonPhase.DONE to run.results, again.phase to again.results)
        assertEquals(1, again.signals.count { it is LessonSignal.Complete })
        assertEquals(3, again.signals.count { it is LessonSignal.Checkpoint })
    }

    @Test
    fun `a lesson that ends without a question`() {
        val short = opera.copy(endPly = 30, steps = opera.steps.filter { it.ply <= 30 })
        val run = LessonRun.start(short, "r", NOW).play().ticks(7).show(NOW).ticks(5)
        assertEquals(LessonPhase.DONE to 30, run.phase to run.ply)
        assertEquals(1, run.signals.count { it is LessonSignal.Complete })
    }

    @Test
    fun `back and forward`() {
        val first = start()
        assertSame(first, first.previous())
        val back = first.next(NOW).previous().previous()
        assertEquals(18, back.ply)
        assertFalse(back.view.canGoBack)
        val playing = first.play().next(NOW)
        assertEquals(19 to false, playing.ply to playing.isPlaying)
        val near = first.nexts(6)
        assertEquals(LessonPhase.WATCH to 24, near.phase to near.ply)
        assertEquals(LessonPhase.GUESS to 24, near.next(NOW).let { it.phase to it.ply })
    }

    // Coming back later

    @Test
    fun `a run goes on at the question that was left`() {
        fun resumed(ply: Int?) = start(LessonResume(ply))
        val saved = mapOf(24 to 24, 21 to 24, 28 to 30, 32 to 32, null to 18, 5 to 18, 33 to 18, 40 to 18)
        saved.forEach { (ply, at) -> assertEquals(at, resumed(ply).ply, "$ply") }
        assertEquals(listOf(LessonSignal.Start(1, isResume = true, contentVersion = 3)), resumed(24).signals)
        assertEquals(LessonPhase.GUESS, resumed(28).phase)
        assertEquals("Challenge 2 / 3", resumed(28).view.challenge.label)
        assertEquals("DONE, CURRENT, PENDING", resumed(28).view.challenge.marks.joinToString())
        assertEquals("Challenge 3 / 3", resumed(32).view.challenge.label)

        val kept = LessonResume(28, mapOf(25 to CheckpointOutcome.HINT, 31 to CheckpointOutcome.SHOWN))
        assertEquals(mapOf(25 to CheckpointOutcome.HINT), start(kept).results)
        assertEquals(1, start(kept).counts.hints)
    }

    @Test
    fun `what the server knows`() {
        fun of(ply: Int?, version: Int = 3, isCompleted: Boolean = false) =
            LessonResume.of(isInProgress = !isCompleted, isCompleted, ply, version, emptyMap(), opera)
        assertEquals(LessonResume(24), of(24))
        assertEquals(LessonResume(null), of(null))
        assertNull(of(24, version = 2))
        assertNull(of(null, isCompleted = true))
        assertEquals(LessonResume(24), of(24, isCompleted = true))
        assertNull(LessonResume.of(isInProgress = false, isCompleted = false, null, 3, emptyMap(), opera))
    }

    @Test
    fun `hints used before leaving are restored`() {
        var run = start(LessonResume(28, mapOf(25 to CheckpointOutcome.FIRST_TRY))).restoreHints(listOf(31, 25, 99))
        assertTrue(run.isHintShown)
        assertEquals(setOf(31), run.hintedPlies)
        run = run.moveNow("b3b8")
        assertEquals(CheckpointOutcome.HINT, run.results[31])
        assertEquals(emptySet(), run.hintedPlies)
        assertEquals(setOf(25), atFirstQuestion().hint().hintedPlies)
        val fresh = atFirstQuestion()
        assertSame(fresh, fresh.restoreHints(emptyList()))
    }

    @Test
    fun `speed, story and a new run`() {
        assertEquals("FAST, FASTER, NORMAL", generateSequence(LessonSpeed.FAST) { it.next }.take(3).joinToString())
        assertTrue(start().toggleStory().isStoryOpen)
        assertFalse(start().toggleStory().toggleStory().isStoryOpen)
        assertFalse(start().toggleStory().closeStory().isStoryOpen)
        val run = atFirstQuestion().show(NOW).withSpeed(LessonSpeed.FAST).restart("run-2", NOW + 5_000)
        assertEquals(LessonRun.start(opera, "run-2", NOW + 5_000, speed = LessonSpeed.FAST), run)
    }

    // What the server gets

    @Test
    fun `a batch leaves old positions out`() {
        val run = start().nexts(5)
        assertEquals(listOf(LessonSignal.Start(1, false, 3), LessonSignal.Position(6, 23)), run.unsent(0))
        assertEquals(emptyList(), run.unsent(6))
        val solved = atFirstQuestion().moveNow("d1d7").unsent(1)
        assertTrue(solved.size == 2 && solved[0] is LessonSignal.Checkpoint && solved[1] is LessonSignal.Position)
        val long = (0 until 40).fold(start()) { state, i -> if (i % 2 == 0) state.next(NOW) else state.previous() }
        assertTrue(long.unsent(0).size <= LessonRun.MAX_BATCH)
    }

    @Test
    fun `the numbers never run out before the end`() {
        val long = (0 until 4_000).fold(start()) { state, i -> if (i % 2 == 0) state.next(NOW) else state.previous() }
        assertEquals(1_950, long.signals.size)
        val end = long.nexts(7).show(NOW).ticks(6).show(NOW).ticks(2).show(NOW)
        assertEquals(LessonPhase.DONE, end.phase)
        assertEquals(3, end.signals.count { it is LessonSignal.Checkpoint })
        assertEquals(1, end.signals.count { it is LessonSignal.Complete })
    }

    @Test
    fun `the duration has limits`() {
        fun duration(now: Long) = atFirstQuestion().show(NOW).ticks(6).show(NOW).ticks(2).show(now).signals.last() as LessonSignal.Complete
        assertEquals(14_400_000, duration(NOW + 20 * 3_600_000).durationMillis)
        assertEquals(0, duration(NOW - 5).durationMillis)
    }

    // Playing by itself

    private class Player(scope: TestScope, first: LessonRun, now: () -> Long) {
        val runs = MutableStateFlow(first)
        val tickedAt = mutableListOf<Long>()
        val job = scope.launch {
            autoplay(runs, now) { at ->
                tickedAt += at
                runs.value = runs.value.tick(at)
            }
        }

        val ply get() = runs.value.ply
    }

    private fun TestScope.advance(player: Player, millis: Long, ply: Int) {
        advanceTimeBy(millis)
        runCurrent()
        assertEquals(ply, player.ply, "at $currentTime")
    }

    @Test
    fun `one move every two seconds`() = runTest {
        val player = Player(this, start(), { currentTime })
        player.runs.value = player.runs.value.play()
        advance(player, 1_999, 18)
        advance(player, 1, 19)
        advance(player, 10_000, 24)
        advance(player, 2_000, 24)
        assertEquals(LessonPhase.GUESS, player.runs.value.phase)
        assertEquals((1..7).map { it * 2_000L }, player.tickedAt)
        advance(player, 60_000, 24)
        player.runs.value = player.runs.value.moveNow("d1d7")
        advance(player, 1_999, 25)
        advance(player, 1, 26)
        player.job.cancel()
    }

    @Test
    fun `another speed and a pause start the wait again`() = runTest {
        val player = Player(this, start(speed = LessonSpeed.FASTER).play(), { currentTime })
        advance(player, 1_000, 19)
        advance(player, 1_000, 20)
        player.runs.value = player.runs.value.withSpeed(LessonSpeed.FAST)
        advance(player, 1_333, 20)
        advance(player, 1, 21)
        advance(player, 500, 21)
        player.runs.value = player.runs.value.pause()
        advance(player, 10_000, 21)
        player.runs.value = player.runs.value.play()
        advance(player, 1_333, 21)
        advance(player, 1, 22)
        player.job.cancel()
        advance(player, 10_000, 22)
    }

    @Test
    fun `late timers do not add up, and a sleeping app does not race`() {
        val run = start().play()
        val clock = AutoplayClock()
        var now = NOW
        repeat(6) { i ->
            val due = assertNotNull(clock.dueAt(run, now))
            assertEquals(if (i == 0) 2_000L else 1_970L, due - now)
            now = due + 30
            clock.played(run, due, now)
            assertTrue(abs(now - NOW - 2_000 * (i + 1)) <= 50)
        }
        val due = assertNotNull(clock.dueAt(run, now))
        now = due + 5_000
        clock.played(run, due, now)
        assertEquals(now + 2_000, clock.dueAt(run, now))
        assertNull(clock.dueAt(run.pause(), now))
    }

    // Stars and the last sentence

    @Test
    fun stars() {
        val table = mapOf((0 to 0) to 3, (1 to 0) to 2, (0 to 1) to 2, (1 to 1) to 1, (2 to 1) to 1, (0 to 3) to 1)
        table.forEach { (used, stars) -> assertEquals(stars, LessonCounts(hints = used.first, shown = used.second).stars, "$used") }
        assertEquals(LessonCounts(), LessonCounts.of(List(3) { CheckpointOutcome.AFTER_WRONG }))
        assertEquals(CheckpointOutcome.AFTER_WRONG, CheckpointOutcome.ofWire("after_wrong"))
        assertNull(CheckpointOutcome.ofWire("other"))
    }

    @Test
    fun `the sentence at the end`() {
        fun summary(a: CheckpointOutcome, b: CheckpointOutcome, c: CheckpointOutcome) = LessonText.summary(mapOf(25 to a, 31 to b, 33 to c), opera)
        val first = CheckpointOutcome.FIRST_TRY
        val wrong = CheckpointOutcome.AFTER_WRONG
        val hint = CheckpointOutcome.HINT
        val shown = CheckpointOutcome.SHOWN
        assertEquals("You found 2 of Morphy's 3 moves on the first try and used one hint on 16.Qb8+.", summary(first, hint, first))
        assertEquals("You found 3 of Morphy's 3 moves on the first try.", summary(first, first, first))
        assertEquals("You found 1 of Morphy's 3 moves on the first try and used 2 hints.", summary(hint, hint, first))
        assertEquals("You found 2 of Morphy's 3 moves on the first try; the coach showed you 16.Qb8+.", summary(first, shown, first))
        assertEquals(
            "You found 0 of Morphy's 3 moves on the first try and used one hint on 16.Qb8+; the coach showed you 13.Rxd7 and 17.Rd8#.",
            summary(shown, hint, shown),
        )
        assertEquals(
            "You found 1 of Morphy's 3 moves on the first try and 13.Rxd7 and 17.Rd8# after wrong tries. Wrong tries don't cost a star.",
            summary(wrong, first, wrong),
        )
        assertEquals(
            "You found 1 of Morphy's 3 moves on the first try and 13.Rxd7 after a wrong try, and used one hint on 16.Qb8+. " +
                "Wrong tries don't cost a star.",
            summary(wrong, hint, first),
        )
        assertEquals(
            "You found 1 of Morphy's 3 moves on the first try; the coach showed you 13.Rxd7.",
            LessonText.summary(mapOf(24 to hint, 25 to shown, 33 to first), opera.copy(steps = opera.steps.reversed())),
        )
        val single = opera.copy(legend = "Anderssen", steps = opera.steps.filter { it.ply == 33 })
        assertEquals("You found 1 of Anderssen's 1 move on the first try.", LessonText.summary(mapOf(33 to first), single))
        assertEquals("16…Nxb8", LessonText.move(checkNotNull(opera.stepAt(32))))
        assertEquals("Carlos'", LessonText.possessive("Carlos"))
    }

    private companion object {
        const val NOW = 1_000_000L
    }
}
