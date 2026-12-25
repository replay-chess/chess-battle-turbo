package tech.playchess.replaychess.core.chess.rating

import kotlin.math.sqrt
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import tech.playchess.replaychess.core.chess.Fixtures

/** `packages/game-core/src/rating/glicko2.test.ts` and `apps/web/features/train/runner-store.test.ts` (the preview). */
class Glicko2Test {
    private val open = GlickoConfig(tau = 0.5, minDeviation = 0.0, maxDeviation = 1e9, maxVolatility = 1.0)

    @Test
    fun `reproduces the worked example of the paper`() {
        val next = Glicko2.update(
            GlickoState(1500.0, 200.0, 0.06),
            listOf(GlickoResult(1400.0, 30.0, 1.0), GlickoResult(1550.0, 100.0, 0.0), GlickoResult(1700.0, 300.0, 0.0)),
            open,
        )
        assertEquals(1464.06, next.rating, 0.02)
        assertEquals(151.52, next.deviation, 0.01)
        assertEquals(0.05999, next.volatility, 0.00001)
    }

    @Test
    fun `matches every reference vector`() {
        val vectors = Fixtures.json("packages/game-core/test/fixtures/glicko2-vectors.json")
            .jsonObject.getValue("vectors").jsonArray.map { it.jsonObject }
        assertEquals(21, vectors.size)
        for (vector in vectors) {
            fun kotlinx.serialization.json.JsonObject.number(key: String) = getValue(key).jsonPrimitive.double
            val player = vector.getValue("player").jsonObject
            val expected = vector.getValue("expected").jsonObject
            val next = Glicko2.update(
                GlickoState(player.number("r"), player.number("rd"), player.number("vol")),
                vector.getValue("games").jsonArray.map { it.jsonObject }.map {
                    GlickoResult(it.number("r"), it.number("rd"), it.number("s"))
                },
                GlickoConfig(vector.number("tau"), 0.0, Double.POSITIVE_INFINITY, Double.POSITIVE_INFINITY),
            )
            val name = vector.getValue("name").jsonPrimitive.content
            assertEquals(expected.number("r"), next.rating, 0.01, "$name r")
            assertEquals(expected.number("rd"), next.deviation, 0.01, "$name rd")
            assertEquals(expected.number("vol"), next.volatility, 0.00001, "$name vol")
        }
    }

    @Test
    fun `a period without games only grows the deviation`() {
        val next = Glicko2.update(GlickoState(1500.0, 200.0, 0.06), emptyList(), open)
        assertEquals(1500.0, next.rating)
        assertEquals(sqrt(200.0 * 200 + (0.06 * 173.7178) * (0.06 * 173.7178)), next.deviation, 1e-9)
    }

    @Test
    fun `a win raises the rating, a loss lowers it and a draw between equals keeps it`() {
        val me = GlickoState(1500.0, 120.0, 0.06)
        fun after(rating: Double, score: Double) =
            Glicko2.update(me, listOf(GlickoResult(rating, 50.0, score)), GlickoConfig.PUZZLE).rating
        assertTrue(after(1700.0, 1.0) > 1500)
        assertTrue(after(1300.0, 0.0) < 1500)
        assertEquals(1500.0, after(1500.0, 0.5), 1e-6)
    }

    @Test
    fun `the puzzle preset gives the web's numbers`() {
        assertEquals(GlickoConfig(0.5, 50.0, 350.0, 0.1), GlickoConfig.PUZZLE)
        fun check(state: GlickoState, puzzle: Double, score: Double, r: Double, rd: Double) {
            val next = Glicko2.update(state, listOf(GlickoResult(puzzle, 50.0, score)), GlickoConfig.PUZZLE)
            assertEquals(r, next.rating, 0.01)
            assertEquals(rd, next.deviation, 0.01)
            assertEquals(0.06, next.volatility, 0.0001)
        }
        check(GlickoState(1484.0, 250.0, 0.06), 1500.0, 1.0, 1607.64, 203.97)
        check(GlickoState(1484.0, 250.0, 0.06), 1500.0, 0.0, 1371.11, 203.97)
        check(GlickoState(1512.0, 80.0, 0.06), 1600.0, 1.0, 1533.95, 78.75)
        check(GlickoState(1512.0, 80.0, 0.06), 1400.0, 0.5, 1506.56, 78.82)
    }

    @Test
    fun `the preset keeps the deviation and the volatility inside their bounds`() {
        val win = listOf(GlickoResult(1500.0, 50.0, 1.0))
        assertEquals(50.0, Glicko2.update(GlickoState(1500.0, 20.0, 0.001), win, GlickoConfig.PUZZLE).deviation)
        val wild = Glicko2.update(GlickoState(1500.0, 20.0, 0.5), win, GlickoConfig.PUZZLE)
        assertEquals(0.1, wild.volatility)
        assertEquals(1521.21, wild.rating, 0.01)
        assertEquals(86.38, wild.deviation, 0.01)
    }

    @Test
    fun `the preview's delta is the difference of the two numbers on the screen`() {
        val preview = PuzzleRatingPreview.of(GlickoState(1512.0, 80.0, 0.06), 1600, 1.0)
        assertEquals(22, preview.delta)
        assertEquals(1534, preview.shown)
        val half = PuzzleRatingPreview.of(GlickoState(1511.6, 80.0, 0.06), 1400, 0.5)
        assertEquals(half.shown - 1512, half.delta)
    }

    @Test
    fun `rounds halves up as JavaScript does`() {
        assertEquals(3, roundLikeWeb(2.5))
        assertEquals(-2, roundLikeWeb(-2.5))
        assertEquals(1485, roundLikeWeb(1484.5))
    }
}
