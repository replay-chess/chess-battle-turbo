import AVFoundation
import Foundation
import Observation
import RCBoard
import RCChess
import RCData
import RCDesign

/// The board that a narrated explanation has reached (`apps/web/features/legend-compare/explanation.ts`).
struct NarrationBoard: Equatable {
    var fen: String
    var lastMove: UCIMove?
    var highlights: [Square: RCHighlight] = [:]
    var arrows: [BoardArrow] = []
    var badges: [Square: RCMoveGrade] = [:]
    /// Centipawns for White, and words.
    var evaluation: (score: Double, words: String)?

    static func == (a: Self, b: Self) -> Bool {
        a.fen == b.fen && a.lastMove == b.lastMove && a.highlights == b.highlights && a.arrows == b.arrows && a.badges == b.badges
            && a.evaluation?.score == b.evaluation?.score && a.evaluation?.words == b.evaluation?.words
    }

    func model(orientation: Side) -> BoardModel {
        BoardModel(
            fen: fen, orientation: orientation, lastMove: lastMove, highlights: highlights, arrows: arrows, badges: badges.mapValues(BoardBadge.grade),
            transition: .review)
    }

    /// The segment that is told at a time.
    static func segment(_ explanation: BoardExplanation, at time: Double) -> Int { explanation.segments.lastIndex { $0.startTime <= time } ?? 0 }

    /// `time` nil: the whole segment.
    init?(_ explanation: BoardExplanation, segment current: Int, time: Double?) {
        guard var chess = try? Chess(fen: explanation.fen) else { return nil }
        let start = chess
        self.init(fen: explanation.fen)

        func apply(_ visual: BoardExplanation.Visual, _ board: inout NarrationBoard) {
            switch visual.type {
            case .clearVisuals:
                board.highlights = [:]
                board.arrows = []
                board.badges = [:]
                board.lastMove = nil
            case .resetBoard:
                chess = start
                board.lastMove = nil
                board.badges = [:]
                board.evaluation = nil
            case .highlight:
                for square in (visual.squares ?? []).compactMap(Square.init) { board.highlights[square] = RCHighlight(rawValue: visual.color ?? "") ?? .yellow }
            case .arrow:
                guard let from = visual.from.flatMap(Square.init), let to = visual.to.flatMap(Square.init) else { return }
                board.arrows.append(BoardArrow(from: from, to: to, paint: .line(RCArrowColor(named: visual.color ?? "") ?? .pv3)))
            case .showMove:
                guard let san = visual.san, let move = chess.play(san: san) ?? chess.play(uci: san) else { return }
                board.lastMove = move.squares
            case .undoMoves:
                for _ in 0..<max(1, Int(visual.count ?? 1)) { _ = chess.undo() }
                board.lastMove = nil
                board.badges = [:]
            case .annotate, .annotateSquare:
                guard let square = visual.square.flatMap(Square.init), let grade = Self.grade(visual.symbol) else { return }
                board.badges[square] = grade
            case .showEvalBar: if let score = visual.score { board.evaluation = (score, visual.description ?? "") }
            case .unknown: break
            }
        }

        let segments = explanation.segments
        let current = min(max(0, current), segments.count - 1)
        for segment in segments.prefix(max(0, current)) { for visual in segment.visuals { apply(visual, &self) } }
        if segments.indices.contains(current) {
            let visuals = segments[current].visuals
            func isReached(_ visual: BoardExplanation.Visual) -> Bool { time.map { (visual.triggerTime ?? 0) <= $0 } ?? true }
            for visual in visuals where visual.type != .showMove && isReached(visual) { apply(visual, &self) }
            if let last = visuals.lastIndex(where: { $0.type == .showMove && isReached($0) }) {
                for visual in visuals[...last] where visual.type == .showMove { apply(visual, &self) }
            }
        }
        fen = chess.fen
    }

    private init(fen: String) { self.fen = fen }

    private static func grade(_ symbol: String?) -> RCMoveGrade? {
        switch symbol {
        case "!!": .brilliant
        case "!": .great
        case "!?": .interesting
        case "?!": .inaccuracy
        case "?": .mistake
        case "??": .blunder
        default: symbol.flatMap(RCMoveGrade.init(rawValue:))
        }
    }
}

/// Plays the narration and moves the board with it. Without sound the segments can still be tapped.
@MainActor @Observable
final class NarrationPlayer {
    let explanation: BoardExplanation
    private(set) var isPlaying = false
    private(set) var isLoading = false
    /// "Audio unavailable. The text below is the same explanation."
    private(set) var hasFailed = false
    private(set) var time = 0.0
    private(set) var segment = 0
    /// What the board shows; nil while the person walks through the moves.
    private(set) var board: NarrationBoard?
    private(set) var rate: Float = 1

    @ObservationIgnored private let audio: URL?
    @ObservationIgnored private var player: AVPlayer?
    @ObservationIgnored private var watching: Task<Void, Never>?

    static let rates: [Float] = [0.75, 1, 1.5]

    init(_ explanation: BoardExplanation, audio: URL?) {
        self.explanation = explanation
        self.audio = audio
    }

    var hasAudio: Bool { audio != nil && !hasFailed }
    var length: Double { explanation.segments.map(\.endTime).max() ?? 0 }

    func toggle() { isPlaying ? pause() : play() }

    private func play() {
        guard let audio else { return }
        let player = player ?? AVPlayer(url: audio)
        self.player = player
        if time >= length { seek(0) }
        isPlaying = true
        player.playImmediately(atRate: rate)
        watching?.cancel()
        watching = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(100))
                guard !Task.isCancelled, let self else { return }
                follow()
            }
        }
        follow()
    }

    private func follow() {
        guard let player, isPlaying else { return }
        if player.currentItem?.status == .failed {
            pause()
            hasFailed = true
            return
        }
        isLoading = player.timeControlStatus == .waitingToPlayAtSpecifiedRate
        let now = player.currentTime().seconds
        if now.isFinite { time = now }
        segment = NarrationBoard.segment(explanation, at: time)
        let next = NarrationBoard(explanation, segment: segment, time: time)
        if next != board { board = next }
        if time >= length { pause() }
    }

    func pause() {
        watching?.cancel()
        player?.pause()
        isPlaying = false
        isLoading = false
    }

    /// The person walks through the moves: the board is theirs again.
    func leave() {
        pause()
        board = nil
    }

    func open(_ index: Int) {
        guard explanation.segments.indices.contains(index) else { return }
        segment = index
        seek(explanation.segments[index].startTime)
        // Playing, the board follows the sound; else the whole segment is there at once.
        if !isPlaying { board = NarrationBoard(explanation, segment: index, time: nil) }
    }

    func seek(_ next: Double) {
        time = next
        player?.seek(to: CMTime(seconds: next, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    func nextRate() {
        rate = Self.rates[((Self.rates.firstIndex(of: rate) ?? 0) + 1) % Self.rates.count]
        if isPlaying { player?.rate = rate }
    }

    static func clock(_ seconds: Double) -> String { String(format: "%d:%02d", Int(seconds) / 60, Int(seconds) % 60) }
}
