import Testing

@testable import RCChess

/// packages/chess-training/src/grade.test.ts and 07 §8.3
@Suite struct SolveRecordTests {
    @Test func theTable() {
        let shown = "You saw the solution, so Again is suggested: it comes back in under 10 minutes."
        let hinted = "Solved with a hint, so Hard is suggested."
        let rows: [(SolveRecord, RecallGrade, String, Bool, Double, Int)] = [
            (.init(), .good, "Solved first time. Pick Easy if it felt instant.", true, 1, 6),
            (.init(hints: 1), .hard, hinted, false, 0.5, 5),
            (.init(hints: 2), .hard, hinted, false, 0.5, 5),
            (.init(wrongs: 1), .again, "One wrong try, so Again is suggested.", false, 0, 0),
            (.init(shown: true, wrongs: 1), .again, shown, false, 0, 0),
            (.init(shown: true), .again, shown, false, 0, 0),
            (.init(solvedWithOtherMove: true), .good, "Good enough. The engine's best was Qc1.", true, 1, 6),
            (.init(wrongs: 3, hints: 1), .again, "3 wrong tries, so Again is suggested.", false, 0, 0),
        ]
        for (record, grade, note, firstTry, score, streak) in rows {
            #expect(record.suggested == grade && record.firstTry == firstTry && record.score == score)
            #expect(record.note(bestSAN: "Qc1") == note)
            #expect(record.streak(after: 5) == streak && record.failed == (streak == 0))
        }
    }

    struct Item: RepeatableItem, Equatable {
        var itemId: String
        var pass = 1
        var preview: String? = "first"
        var previewAfterAgain: String? = "after again"
        var isScheduled: Bool { preview != nil }

        func secondPass(itemId: String) -> Item {
            Item(itemId: itemId, pass: 2, preview: previewAfterAgain, previewAfterAgain: nil)
        }
    }

    func items(_ count: Int) -> [Item] { (0..<count).map { Item(itemId: "i\($0 + 1)") } }

    @Test func aCopyComesThreeItemsLater() {
        #expect(SecondPass.position(after: 0, count: 10) == 4 && SecondPass.position(after: 5, count: 10) == 9)
        #expect(SecondPass.position(after: 7, count: 10) == 10 && SecondPass.position(after: 9, count: 10) == 10)
        var list = items(10)
        #expect(SecondPass.insert(after: 0, in: &list) == 4)
        #expect(list.map(\.itemId) == ["i1", "i2", "i3", "i4", "i1b", "i5", "i6", "i7", "i8", "i9", "i10"])
        #expect(list[4] == Item(itemId: "i1b", pass: 2, preview: "after again", previewAfterAgain: nil))
        var short = items(3)
        SecondPass.insert(after: 2, in: &short)
        #expect(short.map(\.itemId) == ["i1", "i2", "i3", "i3b"])
    }

    @Test func onlyOneCopy() throws {
        var list = items(6)
        SecondPass.insert(after: 1, in: &list)
        let once = list
        let copy = try #require(list.firstIndex { $0.itemId == "i2b" })
        #expect(SecondPass.insert(after: copy, in: &list) == nil, "a copy is not copied")
        #expect(SecondPass.insert(after: 1, in: &list) == nil, "nor is an item twice")
        #expect(list == once)
    }

    @Test func noCopyForAFullListAPracticeItemOrABadIndex() {
        var full = items(40)
        #expect(SecondPass.insert(after: 30, in: &full) == nil && full.count == 40)
        var room = items(39)
        #expect(SecondPass.insert(after: 30, in: &room) != nil && room.count == 40)
        var practice = [Item(itemId: "i1", preview: nil), Item(itemId: "i2")]
        #expect(SecondPass.insert(after: 0, in: &practice) == nil && practice.count == 2)
        #expect(SecondPass.insert(after: 5, in: &practice) == nil)
    }
}
