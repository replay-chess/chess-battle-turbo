import Testing

@testable import RCChess

/// packages/game-core/src/rating/glicko2.test.ts and 07 §8.4
@Suite struct PuzzleRatingTests {
    static let open = Glicko2(volatilityChange: 0.5, deviations: 0...1e9, maximumVolatility: 1)

    func close(_ a: Double, _ b: Double, _ tolerance: Double) -> Bool { abs(a - b) <= tolerance }

    @Test func workedExampleOfThePaper() {
        let next = Self.open.updated(
            PuzzleRating(value: 1500, deviation: 200, volatility: 0.06),
            results: [
                .init(rating: 1400, deviation: 30, score: 1), .init(rating: 1550, deviation: 100, score: 0),
                .init(rating: 1700, deviation: 300, score: 0),
            ])
        #expect(close(next.value, 1464.06, 0.02) && close(next.deviation, 151.52, 0.01))
        #expect(close(next.volatility, 0.05999, 0.00001))
    }

    @Test func withoutResultsOnlyTheDeviationGrows() {
        let next = Self.open.updated(PuzzleRating(value: 1500, deviation: 200, volatility: 0.06), results: [])
        #expect(next.value == 1500)
        #expect(close(next.deviation, (200.0 * 200 + 0.06 * 173.7178 * 0.06 * 173.7178).squareRoot(), 1e-9))
    }

    @Test func bounds() {
        let sure = PuzzleRating(value: 1500, deviation: 20, volatility: 0.001)
        #expect(sure.after(puzzle: 1500, score: 1).rating.deviation == 50)
        let wild = PuzzleRating(value: 1500, deviation: 20, volatility: 0.5).after(puzzle: 1500, score: 1).rating
        #expect(wild.volatility == 0.1 && close(wild.value, 1521.21, 0.01) && close(wild.deviation, 86.38, 0.01))
    }

    /// rating, deviation, volatility, puzzle, score, then the three new values. Made by the server's `glicko2()` with
    /// the `PUZZLE` preset.
    static let states: [(Double, Double, Double, Int, Double, Double, Double, Double)] = [
        (1500, 350, 0.06, 1500, 1, 1675.0756982644232, 248.17054151409985, 0.05999917701570975),
        (1484, 250, 0.06, 1100, 0, 1213.8551361227874, 229.93581922108436, 0.060006574530979136),
        (1512, 80, 0.06, 1650, 0, 1500.9075431701506, 78.90997868919162, 0.05999847281858837),
        (1524.37, 64.2, 0.0598, 1333, 0, 1506.8349571817716, 64.21307005674728, 0.059804537720945176),
        (620, 310, 0.09, 1900, 1, 1166.1987632382904, 310.061378125929, 0.09004421544977319),
        (2350, 55, 0.045, 2600, 1, 2363.916347335263, 55.12383972174255, 0.04500263844464851),
        (1100, 120, 0.1, 1450, 1, 1170.0124716141227, 118.31385437540568, 0.1),
        (1800, 50, 0.06, 1500, 0, 1787.5851365959718, 50.79725246138344, 0.06000753490871148),
        (900, 200, 0.07, 400, 0.5, 804.8646231113509, 193.92932001008577, 0.07000261369534469),
        (1333.3, 175.5, 0.0601, 1810, 0.5, 1405.9581861016238, 170.88865540597052, 0.06010153130518785),
        (1500, 350, 0.06, 1500, 0, 1324.9243017355768, 248.17054151409985, 0.05999917701570975),
        (1484, 250, 0.06, 400, 0.5, 1307.5218251399742, 249.68789444062813, 0.060003209875686275),
        (1512, 80, 0.06, 1810, 0.5, 1524.4156216761876, 79.5858672576912, 0.05999980206606667),
        (1524.37, 64.2, 0.0598, 1500, 1, 1535.193462243463, 63.95640848164101, 0.059799504297592905),
        (620, 310, 0.09, 1100, 0, 591.5309558428861, 285.8429893367646, 0.0899979517955139),
        (2350, 55, 0.045, 1650, 0, 2332.8071881197957, 55.503059829159746, 0.04500523588987048),
        (1100, 120, 0.1, 1333, 0, 1083.727018184899, 116.73586404336936, 0.09999293564210973),
        (1800, 50, 0.06, 1900, 1, 1809.2877077572748, 50.58500391217946, 0.06000218272239761),
        (900, 200, 0.07, 2600, 1, 1128.2209807082954, 200.36130926702776, 0.07002091913080408),
        (1333.3, 175.5, 0.0601, 1450, 1, 1428.047931310974, 158.8991812401238, 0.06010142156933064),
    ]

    @Test func twentyStatesOfTheServer() {
        for (value, deviation, volatility, puzzle, score, newValue, newDeviation, newVolatility) in Self.states {
            let (next, change) = PuzzleRating(value: value, deviation: deviation, volatility: volatility)
                .after(puzzle: puzzle, score: score)
            #expect(close(next.value, newValue, 1e-6), "\(value) against \(puzzle)")
            #expect(close(next.deviation, newDeviation, 1e-6) && close(next.volatility, newVolatility, 1e-6))
            #expect(change == Int(newValue.rounded()) - Int(value.rounded()))
        }
        #expect(Self.states.count == 20)
    }
}
