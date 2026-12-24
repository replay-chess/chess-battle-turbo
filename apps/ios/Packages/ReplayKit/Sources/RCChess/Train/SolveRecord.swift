/// How well the member knew the answer. Raw values are the wire's.
public enum RecallGrade: String, Codable, CaseIterable, Hashable, Sendable {
    case again, hard, good, easy
}

/// What happened while one item was solved, and what follows from it. The server uses the same rules.
public struct SolveRecord: Hashable, Sendable {
    /// The solution was shown.
    public var shown: Bool
    /// Wrong moves played.
    public var wrongs: Int
    /// Hint steps used, 0 to 2.
    public var hints: Int
    /// A position of the member's own game, solved with a right move other than the engine's best.
    public var solvedWithOtherMove: Bool

    public init(shown: Bool = false, wrongs: Int = 0, hints: Int = 0, solvedWithOtherMove: Bool = false) {
        self.shown = shown
        self.wrongs = wrongs
        self.hints = hints
        self.solvedWithOtherMove = solvedWithOtherMove
    }

    public var failed: Bool { shown || wrongs > 0 }
    public var firstTry: Bool { !failed && hints == 0 }

    /// The grade the bar marks. Easy only comes from the member.
    public var suggested: RecallGrade { failed ? .again : hints > 0 ? .hard : .good }

    /// What the puzzle rating counts: 1, 0.5 with a hint, 0 after a wrong move or the solution.
    public var score: Double { failed ? 0 : hints > 0 ? 0.5 : 1 }

    /// The number of items solved in a row, after this one.
    public func streak(after streak: Int) -> Int { failed ? 0 : hints > 0 ? streak : streak + 1 }

    /// The line under the grade buttons. `bestSAN` is the engine's best move.
    public func note(bestSAN: String? = nil) -> String {
        if shown { return "You saw the solution, so Again is suggested: it comes back in under 10 minutes." }
        if wrongs == 1 { return "One wrong try, so Again is suggested." }
        if wrongs > 1 { return "\(wrongs) wrong tries, so Again is suggested." }
        if hints > 0 { return "Solved with a hint, so Hard is suggested." }
        if solvedWithOtherMove, let bestSAN { return "Good enough. The engine's best was \(bestSAN)." }
        return "Solved first time. Pick Easy if it felt instant."
    }
}

/// An item that comes back later in the same session after Again.
public protocol RepeatableItem {
    /// "i3"; the copy is "i3b".
    var itemId: String { get }
    /// 1, or 2 for a copy.
    var pass: Int { get }
    /// False for practice, where the schedule does not change: such an item does not come back.
    var isScheduled: Bool { get }
    /// The second-pass copy with this id. Its grade previews are the ones for after Again, and it has none for a third
    /// pass.
    func secondPass(itemId: String) -> Self
}

/// The Again rule. The server applies the same one, so the ids match.
public enum SecondPass {
    public static let maximumItems = 40

    /// Three items later, or at the end.
    static func position(after index: Int, count: Int) -> Int { min(index + 4, count) }

    /// Puts a copy of the item at `index` back into the list and returns its place. Nil, and nothing changes, when the
    /// item is a copy itself, has one already, is practice, or the list is full.
    @discardableResult
    public static func insert<Item: RepeatableItem>(after index: Int, in items: inout [Item]) -> Int? {
        guard items.indices.contains(index), items.count < maximumItems else { return nil }
        let item = items[index]
        let id = item.itemId + "b"
        guard item.pass == 1, item.isScheduled, !items.contains(where: { $0.itemId == id }) else { return nil }
        let place = position(after: index, count: items.count)
        items.insert(item.secondPass(itemId: id), at: place)
        return place
    }
}
