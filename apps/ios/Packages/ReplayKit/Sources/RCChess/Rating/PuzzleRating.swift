import Foundation

/// A puzzle rating on the Glicko scale, as the server counts it, to show the change before the server answers. The
/// server's own state replaces it later.
public struct PuzzleRating: Hashable, Sendable {
    public var value: Double
    /// Rating deviation: how sure the rating is.
    public var deviation: Double
    public var volatility: Double

    public init(value: Double, deviation: Double, volatility: Double) {
        self.value = value
        self.deviation = deviation
        self.volatility = volatility
    }

    /// The rating after one puzzle, and the change to show ("+12").
    ///
    /// - Parameter score: `SolveRecord.score`; the grade that the member picks does not count.
    public func after(puzzle rating: Int, score: Double) -> (rating: PuzzleRating, change: Int) {
        let opponent = Glicko2.Result(rating: Double(rating), deviation: Glicko2.puzzleDeviation, score: score)
        let next = Glicko2.puzzles.updated(self, results: [opponent])
        return (next, next.shown - shown)
    }

    /// Whole points, as on the screen.
    public var shown: Int { Int((value + 0.5).rounded(.down)) }
}

/// Glicko-2 as in Glickman's paper of 2012, one rating period per call. The steps and the order of the arithmetic are
/// the server's, so both get the same numbers.
struct Glicko2 {
    struct Result {
        var rating: Double
        var deviation: Double
        /// 1 win, 0.5 draw, 0 loss.
        var score: Double
    }

    /// How much the volatility may change in one period (tau).
    var volatilityChange: Double
    var deviations: ClosedRange<Double>
    var maximumVolatility: Double

    static let puzzles = Glicko2(volatilityChange: 0.5, deviations: 50...350, maximumVolatility: 0.1)
    /// A puzzle is an opponent with a known rating.
    static let puzzleDeviation = 50.0

    private static let scale = 173.7178
    private static let base = 1500.0
    private static let precision = 1e-6

    func updated(_ player: PuzzleRating, results: [Result]) -> PuzzleRating {
        let mu = (player.value - Self.base) / Self.scale
        let phi = player.deviation / Self.scale
        let sigma = player.volatility

        guard !results.isEmpty else {
            return PuzzleRating(
                value: player.value, deviation: clamped(Self.scale * (phi * phi + sigma * sigma).squareRoot()),
                volatility: min(sigma, maximumVolatility))
        }

        // Steps 3 and 4: the variance and the improvement that the results alone suggest.
        var inverseVariance = 0.0
        var sum = 0.0
        for result in results {
            let phiJ = result.deviation / Self.scale
            let g = 1 / (1 + (3 * phiJ * phiJ) / (Double.pi * Double.pi)).squareRoot()
            let expected = 1 / (1 + exp(-g * (mu - (result.rating - Self.base) / Self.scale)))
            inverseVariance += g * g * expected * (1 - expected)
            sum += g * (result.score - expected)
        }
        let variance = 1 / inverseVariance
        let delta = variance * sum

        let newSigma = volatility(phi: phi, sigma: sigma, variance: variance, delta: delta)

        // Steps 6 and 7: the new deviation and rating.
        let phiStar = (phi * phi + newSigma * newSigma).squareRoot()
        let newPhi = 1 / (1 / (phiStar * phiStar) + 1 / variance).squareRoot()
        let newMu = mu + newPhi * newPhi * sum
        return PuzzleRating(
            value: Self.scale * newMu + Self.base, deviation: clamped(Self.scale * newPhi),
            volatility: min(newSigma, maximumVolatility))
    }

    /// Step 5: the volatility that fits the results, by the Illinois method.
    private func volatility(phi: Double, sigma: Double, variance v: Double, delta: Double) -> Double {
        let start = log(sigma * sigma)
        let tau = volatilityChange
        func f(_ x: Double) -> Double {
            let ex = exp(x)
            let d = phi * phi + v + ex
            return (ex * (delta * delta - phi * phi - v - ex)) / (2 * d * d) - (x - start) / (tau * tau)
        }
        var a = start
        var b: Double
        if delta * delta > phi * phi + v {
            b = log(delta * delta - phi * phi - v)
        } else {
            var k = 1.0
            while f(start - k * tau) < 0 { k += 1 }
            b = start - k * tau
        }
        var fa = f(a)
        var fb = f(b)
        while abs(b - a) > Self.precision {
            let c = a + ((a - b) * fa) / (fb - fa)
            let fc = f(c)
            if fc * fb < 0 {
                a = b
                fa = fb
            } else {
                fa /= 2
            }
            b = c
            fb = fc
        }
        return exp(a / 2)
    }

    private func clamped(_ deviation: Double) -> Double {
        min(deviations.upperBound, max(deviations.lowerBound, deviation))
    }
}
