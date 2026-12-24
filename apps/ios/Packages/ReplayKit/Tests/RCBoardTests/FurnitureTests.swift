import Foundation
import RCChess
import RCDesign
import Testing

@testable import RCBoard

@Suite("Furniture")
struct FurnitureTests {
    private let end = Date(timeIntervalSinceReferenceDate: 1_000_000)

    private func texts(from seconds: Double, count: Int) -> [String] {
        let face = RCClockFace.running(until: end)
        return ClockSchedule(end: end).entries(from: end.addingTimeInterval(-seconds), mode: .normal).prefix(count)
            .map { ClockText.clock(face.milliseconds(at: $0) ?? -1) }
    }

    @Test("a running clock is drawn once for each second")
    func seconds() {
        #expect(texts(from: 65.4, count: 7) == ["1:05", "1:04", "1:03", "1:02", "1:01", "1:00", "0:59"])
        #expect(texts(from: 60, count: 2) == ["1:00", "0:59"])
        #expect(texts(from: 3601, count: 3) == ["1:00:01", "1:00:00", "59:59"])
    }

    @Test("and once for each tenth below ten seconds, with none left out")
    func tenths() {
        #expect(texts(from: 11.2, count: 5) == ["0:11", "0:10", "0:09.9", "0:09.8", "0:09.7"])
        let all = Array(ClockSchedule(end: end).entries(from: end.addingTimeInterval(-10), mode: .normal))
        let shown = all.map { ClockText.clock(RCClockFace.running(until: end).milliseconds(at: $0) ?? -1) }
        #expect(shown.first == "0:10")
        #expect(shown.last == "0:00")
        // "0:10", a hundred tenths from 9.9 to 0.0, and "0:00".
        #expect(Set(shown).count == 102)
        #expect(shown.count == 102)
    }

    @Test("a clock that is over is drawn once and the schedule ends")
    func over() { #expect(texts(from: -5, count: 10) == ["0:00"]) }

    @Test("the look follows the time left")
    func looks() {
        func ground(_ left: Milliseconds) -> RCClock.Look { RCClock.Look(.running(until: end), left: left) }
        #expect(ground(60_001).ground == RCColor.accent)
        #expect(ground(60_000).ground == RCColor.warn)
        #expect(ground(20_001).ground == RCColor.warn)
        #expect(ground(20_000).ground == RCColor.bad)
        #expect(RCClock.Look(.stopped(0), left: 0).text == RCColor.bad)
        #expect(RCClock.Look(.stopped(5), left: 5).text == RCColor.text)
        #expect(RCClock.Look(.idle(5), left: 5).text == RCColor.textSoft)
    }

    @Test("the ends of a running clock come from the server's values")
    func fromClocks() {
        let clocks = Clocks(white: 61_000, black: 30_000, run: .white, at: 5_000)
        #expect(RCClockFace.running(clocks, .white, now: 6_000, date: end) == .running(until: end.addingTimeInterval(60)))
    }

    @Test("the alarm rings once, and again only after eleven seconds")
    func alarm() {
        var alarm = LowTimeAlarm()
        let left: [(Milliseconds, Bool)] = [
            (12_000, true), (10_000, true), (9_999, true), (9_000, true), (10_500, true), (9_500, true), (11_000, false), (9_900, false),
            (9_900, true), (0, true),
        ]
        var rang: [Bool] = []
        for (time, isRunning) in left { rang.append(alarm.rings(time, isRunning: isRunning)) }
        #expect(rang == [false, false, true, false, false, false, false, false, true, false])
        var over = LowTimeAlarm()
        let atZero = over.rings(0, isRunning: true)
        #expect(!atZero)
    }

    @Test func moveItems() {
        let moves = RCMoveItem.list(["Nf6", "c4", "e6"], startPly: 21)
        #expect(moves.map(\.text) == ["11…Nf6", "12.c4", "12…e6"])
        #expect(moves.map(\.side) == [.black, .white, .black])
        let rows = RCMoveList.rows(moves)
        #expect(rows.map(\.number) == [11, 12])
        #expect(rows[0].white == nil && rows[0].black?.san == "Nf6")
        #expect(rows[1].white?.san == "c4" && rows[1].black?.san == "e6")
        #expect(RCMoveItem(ply: 23, san: "Qxe6", grade: .blunder).spoken == "12. White, Qxe6, Blunder")
    }

    @Test(arguments: [
        ("Nf3", "g1f3"), ("nf3", "g1f3"), (" e4 ", "e2e4"), ("e2e4", "e2e4"), ("E2-E4", "e2e4"), ("Nf4", nil), ("e5", nil), ("hello", nil),
        ("", nil),
    ])
    func typedMoves(text: String, uci: String?) { #expect(RCMoveField.move(text, in: start)?.uci == uci) }

    @Test func typedCastlingAndPromotion() {
        let castles = "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1"
        #expect(RCMoveField.move("0-0", in: castles)?.uci == "e1g1")
        #expect(RCMoveField.move("O-O-O", in: castles)?.uci == "e1c1")
        let promotes = "8/1P6/8/8/8/8/8/k1K5 w - - 0 1"
        #expect(RCMoveField.move("b8=Q+", in: promotes)?.uci == "b7b8q")
        #expect(RCMoveField.move("b8=N", in: promotes)?.uci == "b7b8n")
    }

    @Test func targetsOfTheStart() throws {
        let targets = try Chess(fen: start).boardTargets
        #expect(targets.count == 10)
        #expect(Set(targets["g1"] ?? []) == ["f3", "h3"])
        let promotes = try Chess(fen: "8/1P6/8/8/8/8/8/k1K5 w - - 0 1").boardTargets
        #expect(promotes["b7"] == ["b8"])
    }
}
