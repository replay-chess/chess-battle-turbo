package tech.playchess.replaychess.core.realtime.game

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized
import tech.playchess.replaychess.core.realtime.testing.Repo
import tech.playchess.replaychess.core.realtime.wire.child
import tech.playchess.replaychess.core.realtime.wire.number
import tech.playchess.replaychess.core.realtime.wire.text

/**
 * The transcripts of whole games that the web and the socket server are tested with (packages/chess-fixtures/socket),
 * replayed for every role (port of packages/game-core/src/testing/golden.ts).
 */
@RunWith(Parameterized::class)
class GoldenTranscriptTest(private val name: String) {
    @Test
    fun `ends in the state of the design`() {
        val transcript = Repo.json("$FOLDER/$name.json")
        assertEquals(1L, transcript.number("format"))
        val expected = transcript.child("expect")!!
        check(expected.isNotEmpty())
        for ((role, expectation) in expected) {
            if (expectation is JsonNull) continue
            val view = TranscriptReplay(transcript, role).view()
            val expect = expectation.jsonObject
            assertEquals("$role primary", expect.text("primary"), view?.primary?.key)
            checkNotNull(view)
            // The files name the modifiers that matter, not every one.
            val modifiers = expect["modifiers"]?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty()
            assertEquals("$role modifiers", emptyList<String>(), modifiers - view.modifiers.map { it.key }.toSet())
            expect.text("zone")?.let { assertEquals("$role zone", it, view.zone.key) }
            expect.text("actions")?.let { assertEquals("$role actions", it, view.actions.key) }
            // "rematch_expired_left": the code and its reason.
            expect.text("toast")?.let { wanted ->
                val toast = view.toast
                assertTrue("$role toast $wanted, not $toast", wanted == toast?.code?.key || wanted == "${toast?.code?.key}_${toast?.params?.reason}")
            }
        }
    }

    companion object {
        private const val FOLDER = "packages/chess-fixtures/socket/transcripts"

        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun names(): List<String> = Repo.file(FOLDER).listFiles { it.extension == "json" }!!.map { it.nameWithoutExtension }.sorted()
            .also { check(it.size == 50) { "${it.size} transcripts" } }
    }
}
