package tech.playchess.replaychess.core.chess.rules

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.chess.Fixtures
import tech.playchess.replaychess.core.chess.array
import tech.playchess.replaychess.core.chess.boolean
import tech.playchess.replaychess.core.chess.child
import tech.playchess.replaychess.core.chess.int
import tech.playchess.replaychess.core.chess.long
import tech.playchess.replaychess.core.chess.objects
import tech.playchess.replaychess.core.chess.string
import tech.playchess.replaychess.core.chess.stringOrNull
import tech.playchess.replaychess.core.chess.strings
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/** The golden vectors of `04` section 12, made by running the web's own rules. */
class ChessVectorsTest {
    @Test
    fun `every legal move, its SAN and the FEN after it`() {
        var checked = 0
        for (position in Fixtures.vectors.objects("positions")) {
            val name = position.string("name")
            val fen = position.string("fen")
            val chess = Chess(fen)
            assertEquals(position.string("fenOut"), chess.fen, name)
            assertEquals(position.int("startPly"), Fen.startPlyOf(fen), name)
            assertEquals(position.boolean("inCheck"), chess.isCheck, name)
            assertEquals(position["end"].toEnd(), chess.detectEnd(), name)
            val expected = position.array("moves").map { move -> move.jsonArray.map { it.jsonPrimitive.content } }
            val actual = chess.legalMoves().map { move ->
                val after = Chess(fen).also { assertNotNull(it.play(move.uci)) }
                listOf(move.uci, move.san, after.fen)
            }
            assertEquals(expected, actual, name)
            assertEquals(position.string("fenOut"), chess.fen, "$name: nothing changed")
            checked += expected.size
        }
        assertEquals(12, Fixtures.vectors.objects("positions").size)
        assertEquals(Fixtures.vectors.objects("positions").sumOf { it.array("moves").size }, checked)
    }

    @Test
    fun `replays with SAN, FEN and end after every ply`() {
        for (replay in Fixtures.vectors.objects("replays")) {
            val name = replay.string("name")
            val start = replay.string("startFen")
            val moves = replay.strings("moves")
            val chess = Chess(start)
            val sans = mutableListOf<String>()
            val fens = mutableListOf<String>()
            val ends = mutableListOf<String?>()
            for (uci in moves) {
                sans += assertNotNull(chess.play(uci), "$name $uci").san
                fens += chess.fen
                ends += chess.detectEnd()?.method?.wire
            }
            assertEquals(replay.strings("sans"), sans, name)
            assertEquals(replay.strings("fenAfterEachPly"), fens, name)
            val expectedEnds = replay.array("endAfterEachPly").map { if (it is JsonNull) null else it.jsonPrimitive.content }
            assertEquals(expectedEnds, ends, name)
            assertEquals(replay["end"].toEnd(), chess.detectEnd(), name)

            val line = assertIs<GameLine.Replay.Ok>(GameLine.replay(start, moves)).line
            assertEquals(sans, line.sans)
            assertEquals(fens, line.fens().drop(1))
            assertEquals(chess.detectEnd(), line.end)
            assertEquals(moves, assertNotNull(GameLine.replaySan(start, sans)).ucis)

            repeat(moves.size) { chess.undo() }
            assertEquals(Chess(start).fen, chess.fen, "$name: taken back")
            assertNull(chess.undo())
            for (uci in moves) assertNotNull(chess.play(uci))
            assertEquals(ends.lastOrNull(), chess.detectEnd()?.method?.wire, "$name: the counts were taken back too")
        }
    }

    @Test
    fun `insufficient material, flags and the balance`() {
        for (case in Fixtures.vectors.objects("insufficient")) {
            val fen = case.string("fen")
            assertEquals(case.boolean("insufficient"), Chess(fen).isInsufficientMaterial, fen)
            assertEquals(case["whiteFlags"].toEnd(), flagOutcome(fen, Side.WHITE), fen)
            assertEquals(case["blackFlags"].toEnd(), flagOutcome(fen, Side.BLACK), fen)
            val material = case.child("material")
            val actual = Material.of(fen)
            assertEquals(material.int("w") to material.int("b"), actual.white to actual.black, fen)
            assertEquals(Side.ofWire(material.stringOrNull("ahead")), actual.ahead, fen)
            assertEquals(material.int("diff"), actual.difference, fen)
        }
    }

    @Test
    fun `FENs and why they are refused`() {
        for (case in Fixtures.vectors.objects("badFens")) {
            val fen = case.string("fen")
            assertEquals(case.stringOrNull("error"), Fen.errorIn(fen), fen)
            assertEquals(case.boolean("ok"), Fen.isValid(fen), fen)
        }
        assertEquals("missing white king", assertFailsWith<FenException> { Chess("4k3/8/8/8/8/8/8/8 w - - 0 1") }.message?.substringAfter(": "))
    }

    @Test
    fun `one UCI move`() {
        for (case in Fixtures.vectors.objects("applyUci")) {
            val name = "${case.string("fen")} ${case.string("uci")}"
            val chess = Chess(case.string("fen"))
            val before = chess.fen
            val move = chess.play(case.string("uci"))
            assertEquals(case.boolean("accepted"), move != null, name)
            if (move == null) {
                assertEquals(before, chess.fen, name)
            } else {
                assertEquals(case.string("uciOut"), move.uci, name)
                assertEquals(case.string("san"), move.san, name)
            }
        }
    }

    @Test
    fun `premove destinations`() {
        for (case in Fixtures.vectors.objects("premoveDests")) {
            val side = checkNotNull(Side.ofWire(case.string("side")))
            val expected = case.child("dests").mapValues { (_, squares) -> squares.jsonArray.map { it.jsonPrimitive.content } }
            val actual = Premoves.destinations(case.string("fen"), side)
                .map { (from, to) -> from.name to to.map { it.name }.sorted() }
                .toMap()
            assertEquals(expected, actual, case.string("fen"))
        }
    }

    @Test
    fun `perft counts`() {
        val positions = Fixtures.fixture("perft/positions.json").jsonObject.objects("positions")
        for (position in positions) {
            val chess = Chess(position.string("fen"))
            val required = if ("required" in position) position.int("required") else 3
            for (depth in position.child("depths").keys) {
                if (depth.toInt() > required) continue
                assertEquals(position.child("depths").long(depth), chess.perft(depth.toInt()), "${position.string("name")} $depth")
            }
        }
    }

    private fun JsonElement?.toEnd(): GameEnd? {
        if (this == null || this is JsonNull) return null
        return GameEnd(EndMethod.ofWire(jsonObject.string("method")), Side.ofWire(jsonObject.stringOrNull("winner")))
    }
}
