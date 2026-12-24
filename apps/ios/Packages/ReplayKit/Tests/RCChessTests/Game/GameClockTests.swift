import Foundation
import RCTestSupport
import Testing

@testable import RCChess

/// packages/game-core/test/clock.test.ts and the `clocks` vectors
@Suite struct GameClockTests {
    func charge(_ charge: Clocks.MoveCharge) throws -> Clocks.ChargedMove {
        guard case .charged(let move) = charge else { throw Unexpected() }
        return move
    }
    struct Unexpected: Error {}

    @Test func aMoveCostsItsTimeAndEarnsTheIncrement() throws {
        let clocks = Clocks(white: 100_000, black: 90_000, run: .white, at: 1_000)
        let move = try charge(clocks.charging(.white, at: 6_000, increment: 3_000))
        #expect(move.spent == 5_000 && move.left == 98_000)
        #expect(move.clocks == Clocks(white: 98_000, black: 90_000, run: .black, at: 6_000))
    }

    @Test func lagCredit() throws {
        #expect(Clocks.lagCredit(roundTrip: 200, used: 0, initial: 300_000) == 100)
        #expect(Clocks.lagCredit(roundTrip: 2_000, used: 0, initial: 300_000) == 250)
        #expect(
            Clocks.lagCredit(roundTrip: 2_000, used: 2_900, initial: 60_000) == 100,
            "5 % of a minute, less what was used")
        #expect(Clocks.lagCredit(roundTrip: 2_000, used: 3_000, initial: 60_000) == 0)
        #expect(Clocks.lagCredit(roundTrip: 441.8, used: 0, initial: 300_000) == 220, "whole milliseconds")
        let clocks = Clocks(white: 100_000, black: 90_000, run: .white, at: 0)
        let move = try charge(clocks.charging(.white, at: 1_000, increment: 3_000, lagCredit: 150))
        #expect(move.spent == 850 && move.lagCredit == 150)
    }

    @Test func aPremoveCostsAtLeastATenthOfASecond() throws {
        let clocks = Clocks(white: 100_000, black: 90_000, run: .white, at: 5_000)
        let move = try charge(clocks.charging(.white, at: 5_010, increment: 3_000, isPremove: true))
        #expect(move.spent == 100 && move.lagCredit == 0)
    }

    @Test func noTimeLeftIsTooLate() throws {
        let clocks = Clocks(white: 2_000, black: 90_000, run: .white, at: 0)
        #expect(clocks.charging(.white, at: 2_000, increment: 3_000) == .flagged(remaining: 0))
        _ = try charge(clocks.charging(.white, at: 1_999, increment: 3_000))
    }

    @Test func remainingStoppedFlagAndSpent() {
        let clocks = Clocks(white: 10_000, black: 20_000, run: .black, at: 1_000)
        #expect(clocks.remaining(.black, at: 6_000) == 15_000)
        #expect(clocks.remaining(.white, at: 6_000) == 10_000)
        #expect(clocks.remaining(.black, at: 100_000) == 0)
        #expect(clocks.rawRemaining(.black, at: 100_000) == -79_000)
        #expect(clocks.stopped(at: 6_000) == Clocks(white: 10_000, black: 15_000, run: nil, at: 6_000))
        #expect(clocks.flagTime == 21_000 && Clocks.initial(5, at: 0).flagTime == nil)
        #expect(
            Clocks.spent(after: [300_000, 300_000, 290_000, 280_000], initial: 300_000, increment: 2_000)
                == [0, 0, 12_000, 22_000])
    }

    @Test func clockText() {
        for (milliseconds, text) in [
            (600_000, "10:00"), (61_000, "1:01"), (60_000, "1:00"), (10_000, "0:10"), (9_960, "0:09.9"),
            (9_600, "0:09.6"),
            (40, "0:00.0"), (0, "0:00"), (-5, "0:00"), (3_725_000, "1:02:05"),
        ] { #expect(ClockText.clock(milliseconds) == text) }
        #expect(ClockText.countdown(29_100) == "0:30" && ClockText.countdown(0) == "0:00")
    }

    @Test func tones() {
        #expect(ClockText.tone(60_001, running: true) == .normal)
        #expect(ClockText.tone(60_000, running: true) == .amber)
        #expect(ClockText.tone(20_001, running: true) == .amber)
        #expect(ClockText.tone(20_000, running: true) == .red)
        #expect(ClockText.tone(5_000, running: false) == .normal)
        #expect(ClockText.tone(0, running: false) == .zero)
    }

    struct TextCase: Decodable {
        var ms: Int
        var clock: String
        var countdown: String
    }

    @Test func vectors() throws {
        let cases: [TextCase] = try Fixture.vector("clocks")
        #expect(cases.count == 16)
        for item in cases {
            #expect(ClockText.clock(item.ms) == item.clock, "\(item.ms)")
            #expect(ClockText.countdown(item.ms) == item.countdown, "\(item.ms)")
        }
    }

    @Test func wireForm() throws {
        let json = Data(#"{"w":600000,"b":599999.6,"run":"w","at":1700000000000.25}"#.utf8)
        let clocks = try JSONDecoder().decode(Clocks.self, from: json)
        #expect(clocks == Clocks(white: 600_000, black: 600_000, run: .white, at: 1_700_000_000_000))
        #expect(try JSONDecoder().decode(Clocks.self, from: JSONEncoder().encode(clocks)) == clocks)
    }
}
