package tech.playchess.replaychess.core.chess.rating

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.min
import kotlin.math.sqrt

/** A rating on the Glicko scale: the rating, its deviation and its volatility. */
data class GlickoState(val rating: Double, val deviation: Double, val volatility: Double)

/** One game of a rating period. [score] is 1 for a win, 0.5 for a draw and 0 for a loss. */
data class GlickoResult(val rating: Double, val deviation: Double, val score: Double)

/** @property tau how much the volatility may change in one period. */
data class GlickoConfig(val tau: Double, val minDeviation: Double, val maxDeviation: Double, val maxVolatility: Double) {
    companion object {
        /** What the server uses for the puzzle rating. */
        val PUZZLE = GlickoConfig(tau = 0.5, minDeviation = 50.0, maxDeviation = 350.0, maxVolatility = 0.1)
    }
}

/**
 * Glicko-2 as in Mark Glickman's "Example of the Glicko-2 system" (2012), one rating period per call. The order of the
 * operations is that of `packages/game-core/src/rating/glicko2.ts`, so the app previews the number the server will store.
 */
object Glicko2 {
    private const val SCALE = 173.7178
    private const val BASE = 1500.0
    private const val EPSILON = 1e-6

    /** Without [results] only the deviation grows. */
    fun update(state: GlickoState, results: List<GlickoResult>, config: GlickoConfig): GlickoState {
        val mu = (state.rating - BASE) / SCALE
        val phi = state.deviation / SCALE
        val sigma = state.volatility
        if (results.isEmpty()) {
            return GlickoState(
                rating = state.rating,
                deviation = clamp(SCALE * sqrt(phi * phi + sigma * sigma), config),
                volatility = min(sigma, config.maxVolatility),
            )
        }

        var information = 0.0
        var surprise = 0.0
        for (result in results) {
            val phiJ = result.deviation / SCALE
            val g = 1 / sqrt(1 + (3 * phiJ * phiJ) / (PI * PI))
            val expected = 1 / (1 + exp(-g * (mu - (result.rating - BASE) / SCALE)))
            information += g * g * expected * (1 - expected)
            surprise += g * (result.score - expected)
        }
        val variance = 1 / information
        val newSigma = newVolatility(phi, sigma, variance, variance * surprise, config.tau)

        val phiStar = sqrt(phi * phi + newSigma * newSigma)
        val newPhi = 1 / sqrt(1 / (phiStar * phiStar) + 1 / variance)
        return GlickoState(
            rating = SCALE * (mu + newPhi * newPhi * surprise) + BASE,
            deviation = clamp(SCALE * newPhi, config),
            volatility = min(newSigma, config.maxVolatility),
        )
    }

    /** Step 5 of the paper: the Illinois algorithm. */
    private fun newVolatility(phi: Double, sigma: Double, variance: Double, delta: Double, tau: Double): Double {
        val a = ln(sigma * sigma)
        fun f(x: Double): Double {
            val ex = exp(x)
            val d = phi * phi + variance + ex
            return (ex * (delta * delta - phi * phi - variance - ex)) / (2 * d * d) - (x - a) / (tau * tau)
        }

        var low = a
        var high: Double
        if (delta * delta > phi * phi + variance) {
            high = ln(delta * delta - phi * phi - variance)
        } else {
            var k = 1
            while (f(a - k * tau) < 0) k += 1
            high = a - k * tau
        }
        var fLow = f(low)
        var fHigh = f(high)
        while (abs(high - low) > EPSILON) {
            val next = low + ((low - high) * fLow) / (fHigh - fLow)
            val fNext = f(next)
            if (fNext * fHigh < 0) {
                low = high
                fLow = fHigh
            } else {
                fLow /= 2
            }
            high = next
            fHigh = fNext
        }
        return exp(low / 2)
    }

    private fun clamp(deviation: Double, config: GlickoConfig): Double =
        deviation.coerceIn(config.minDeviation, config.maxDeviation)
}
