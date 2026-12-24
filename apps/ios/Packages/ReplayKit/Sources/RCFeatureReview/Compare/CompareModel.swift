import Foundation
import Observation
import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime

/// RV8: the member's game beside the legend's, from the same position.
@MainActor @Observable
final class CompareModel {
    enum Phase: Equatable {
        case loading
        case ready
        case missing
        case locked(PaywallReason)
        case failed(APIError)
    }

    enum LineSide { case yours, legend }

    private(set) var phase = Phase.loading
    private(set) var compare: LegendCompare?
    private(set) var yours: GameLine?
    private(set) var legend: GameLine?
    /// Which line the stepper walks.
    private(set) var side = LineSide.yours
    /// Moves played on that line, 0 is the start.
    private(set) var position = 0
    var tab: LegendCompareTab { didSet { if tab != oldValue { tabChanged() } } }
    var narration: NarrationPlayer?

    let ref: String
    private let opensAt: Int?
    private let services: AppServices
    private var hasAskedForChances = false

    init(ref: String, tab: LegendCompareTab?, ply: Int?, services: AppServices) {
        self.ref = ref
        self.tab = tab ?? .explanation
        opensAt = ply
        self.services = services
        if tab == .legendMoves { side = .legend }
    }

    func load() async {
        do {
            let fresh = try await services.api.value(.legendCompare(ref, explanation: true).reloading())
            take(fresh)
            await computeIfNeeded(fresh)
        } catch {
            guard error.code != .cancelled else { return }
            if let reason = error.paywallReason, compare == nil { return phase = .locked(reason) }
            guard compare == nil else { return }
            phase = [.notFound, .forbidden].contains(error.code) ? .missing : .failed(error)
        }
    }

    private func take(_ fresh: LegendCompare) {
        let isFirst = compare == nil
        compare = fresh
        yours = GameLine(startFEN: fresh.startFen, startPly: fresh.startPly, moves: fresh.yourLine.uci)
        legend = GameLine(startFEN: fresh.startFen, startPly: fresh.startPly, moves: fresh.legendLine.uci)
        guard yours != nil, legend != nil else { return phase = .failed(APIError(code: .contractMismatch)) }
        if isFirst { position = min(max(0, opensAt ?? split ?? last), last) }
        if narration == nil, let explanation = fresh.explanation, !explanation.segments.isEmpty {
            narration = NarrationPlayer(explanation, audio: fresh.audioUrl.flatMap(URL.init(string:)))
        }
        phase = .ready
    }

    /// The chances after the split are searched once, when the screen that shows them opens.
    private func computeIfNeeded(_ fresh: LegendCompare) async {
        guard !hasAskedForChances, services.session.isMember, fresh.status == .factsReady, fresh.analysisStatus == .done,
            fresh.evalAtDivergence == nil, fresh.divergence?.by == .user, fresh.attempts < 3
        else { return }
        hasAskedForChances = true
        _ = try? await services.api.value(.computeLegendCompare(ref))
    }

    func take(_ event: RealtimeEvent) async {
        guard event.name == RealtimeEvent.resync || event.payload["gameRef"]?.stringValue == ref else { return }
        await load()
    }

    // MARK: The board

    var split: Int? { compare?.divergence?.ply }
    private var line: GameLine? { side == .yours ? yours : legend }
    var last: Int { line?.moves.count ?? 0 }
    var isAtSplit: Bool { position == split }

    private func tabChanged() {
        switch tab {
        case .yourMoves: side = .yours
        case .legendMoves: side = .legend
        case .explanation, .practice: break
        }
        narration?.pause()
        if tab != .explanation { narration?.leave() }
        position = min(position, last)
    }

    /// A step of the person ends the narration.
    func show(_ next: Int, on side: LineSide? = nil) {
        narration?.leave()
        if let side { self.side = side }
        let next = min(max(0, next), last)
        if next != position { services.haptics.play(.select) }
        position = next
    }

    static let legendArrow = RCColor.Values.sky500.light
    static let yourArrow = RCColorValue(0x5A5A5A, 0.85)

    var board: BoardModel? {
        guard let compare, let line else { return nil }
        if let shown = narration?.board { return shown.model(orientation: compare.you) }
        var model = line.model(after: position - 1, orientation: compare.you)
        if isAtSplit, let split = compare.divergence {
            if let move = UCIMove(split.userUci) { model.arrows.append(BoardArrow(move, paint: .color(Self.yourArrow))) }
            if let move = UCIMove(split.legendUci) { model.arrows.append(BoardArrow(move, paint: .color(Self.legendArrow))) }
        }
        return model
    }

    var boardLabel: String {
        guard let compare, let line else { return "Board" }
        let place = position == 0 ? "Starting position" : "Position after \(line.text(of: position - 1))"
        let name = compare.legend.name
        guard isAtSplit, let split = compare.divergence else { return "\(place) in \(side == .yours ? "your line" : "\(name)’s line")." }
        let who = split.by == .user ? "you played" : "the game went"
        return "\(place). \(line.turn(after: position - 1)): \(who) \(split.moveLabel)\(split.userSan), \(name) played \(split.moveLabel)\(split.legendSan). "
            + "The grey arrow is the game’s move, the blue arrow \(name)’s."
    }

    /// "Move 12.Ba4"
    var positionLabel: String { position == 0 ? "Start" : line.map { "Move \($0.text(of: position - 1))" } ?? "" }

    // MARK: Where the buttons lead

    /// Practice goes on from the position on the board, when that is one of the member's game.
    var practice: PracticeStart {
        guard let compare else { return .game(ref: ref, ply: nil) }
        let ply = side == .yours && narration?.board == nil ? min(position, max(0, (yours?.moves.count ?? 0) - 1)) : compare.practice.ply
        return .game(ref: ref, ply: ply)
    }

    /// Nil: the coach answers only from a finished analysis.
    var coach: CoachLink? {
        guard let compare, compare.analysisStatus != .skipped, services.session.flag("coach"), services.session.isMember else { return nil }
        return CoachLink(gameRef: ref, ply: compare.divergence?.ply ?? compare.practice.ply, from: .compare)
    }
}

/// The words beside the board (`apps/web/features/legend-compare/model.ts`).
enum CompareText {
    static func title(_ tab: LegendCompareTab, _ name: String) -> String {
        switch tab {
        case .explanation: "Explanation"
        case .yourMoves: "Your Moves"
        case .legendMoves: "\(name)’s Moves"
        case .practice: "Practice"
        }
    }

    static func chances(_ compare: LegendCompare) -> (text: String, isPending: Bool)? {
        guard compare.divergence?.by == .user, compare.status != .failed else { return nil }
        if let chances = compare.evalAtDivergence {
            return (
                "Win chances after the split: you \(Int(chances.userWin.rounded()))% · \(compare.legend.name) \(Int(chances.legendWin.rounded()))%", false
            )
        }
        return compare.analysisStatus == .done
            ? ("Working out the win chances after the split…", true) : ("Win chances after the split appear when the game’s analysis finishes.", false)
    }

    static func yourMoves(_ compare: LegendCompare) -> String {
        guard let split = compare.divergence, split.by == .user else { return "\(compare.paragraph) \(compare.outcomeLine)" }
        return "You left \(compare.legend.name)’s path on \(split.moveLabel)\(split.userSan). \(compare.outcomeLine)"
    }

    static func legendMoves(_ compare: LegendCompare) -> String {
        let name = compare.legend.name
        let winner: Side? =
            switch compare.legendResult {
            case .whiteWon: .white
            case .blackWon: .black
            case .draw, .unknown: nil
            }
        let end = winner == nil ? "drew" : winner == compare.you ? "won" : "lost"
        let head = compare.legendTotalMoves.map { "\(name) \(end) in \(counted($0, "move"))." } ?? "\(name) \(end) this game."
        return "\(head) \(name)’s moves are in blue."
    }

    static func practice(_ compare: LegendCompare) -> String {
        let number = (compare.startPly + compare.practice.ply) / 2 + 1
        let more = compare.divergence?.by == .user ? " and try \(compare.legend.name)’s move yourself." : "."
        return "Play on from move \(number) against the engine\(more)"
    }
}
