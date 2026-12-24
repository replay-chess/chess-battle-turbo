import Foundation
import RCChess
import RCData

/// What the coach answered, or what is there of it so far. Only checked sentences ever get here.
struct CoachAnswer: Equatable, Sendable {
    struct Sentence: Equatable, Sendable {
        var text: String
        var checks: [CoachCheck]
    }

    enum State: Equatable, Sendable {
        /// Nothing to read yet; what the coach is doing, when the server says it.
        case thinking(String?)
        case writing
        /// Sentences were taken back.
        case rechecking
        case complete
        case stopped
        case failed(String)
        /// The engine's line in place of an answer.
        case fallback(CoachFallback)
    }

    /// The message's ref. Nil until the server has begun.
    var ref: String?
    /// The board the answer is about.
    var ply: Int?
    var sentences: [Sentence] = []
    var state: State
    var isVerified = false
    /// The same answer as before.
    var isReplay = false
    var annotation: CoachAnnotation?
    var isRetryable = true

    var text: String { sentences.map(\.text).joined(separator: " ") }

    var isWorking: Bool {
        switch state {
        case .thinking, .writing, .rechecking: true
        case .complete, .stopped, .failed, .fallback: false
        }
    }

    /// Can be written again.
    var canRetry: Bool {
        guard isRetryable else { return false }
        return switch state {
        case .stopped, .failed, .fallback: true
        case .thinking, .writing, .rechecking, .complete: false
        }
    }
}

extension CoachAnswer {
    static let couldNotAnswer = "The coach couldn’t answer."
    static let connectionLost = "Connection lost. The part above was checked."

    init(_ message: CoachMessage) {
        ref = message.ref
        ply = message.ply
        sentences = message.sentences.filter(\.v).map { Sentence(text: $0.t, checks: $0.c ?? []) }
        isVerified = message.verified
        annotation = message.annotations
        isRetryable = message.retryable ?? true
        state =
            switch message.status {
            case .complete: .complete
            case .aborted: .stopped
            case .fallback: message.fallback.map(State.fallback) ?? .failed(Self.couldNotAnswer)
            case .streaming: .thinking(nil)
            case .failed, .unknown: .failed(Self.couldNotAnswer)
            }
    }

    /// Arrows and squares arrive in parts: at most four arrows, six squares and the first line.
    mutating func merge(_ more: CoachAnnotation) {
        guard var whole = annotation else { return annotation = more }
        for arrow in more.arrows where whole.arrows.count < 4 && !whole.arrows.contains(where: { $0.from == arrow.from && $0.to == arrow.to }) {
            whole.arrows.append(arrow)
        }
        for square in more.squares where whole.squares.count < 6 && !whole.squares.contains(square) { whole.squares.append(square) }
        whole.line = whole.line ?? more.line
        annotation = whole
    }
}

/// A question and its answer.
struct CoachTurn: Equatable, Identifiable, Sendable {
    /// The question's `clientId`, or the ref of a stored message.
    let id: String
    var question: String?
    /// To send it again under the same name.
    var ask: CoachQuestion?
    var userRef: String?
    var answer: CoachAnswer?

    /// Stored messages, oldest first, as questions with their answers.
    static func turns(_ messages: [CoachMessage]) -> [CoachTurn] {
        messages.reduce(into: []) { turns, message in
            switch message.role {
            case .user: turns.append(CoachTurn(id: message.ref, question: message.text, userRef: message.ref))
            case .coach:
                if let last = turns.last, last.answer == nil {
                    turns[turns.count - 1].answer = CoachAnswer(message)
                } else {
                    turns.append(CoachTurn(id: message.ref, answer: CoachAnswer(message)))
                }
            case .unknown: break
            }
        }
    }
}

/// Which of an answer's drawings belong on the board that is shown (`apps/web/lib/coach/drawable.ts`).
enum CoachDrawing {
    /// Nil when nothing is left to draw: an arrow has to be a legal move here, and a sentence has to name it as one that
    /// is played from this position.
    static func drawable(_ answer: CoachAnswer, on fen: String) -> CoachAnnotation? {
        guard var annotation = answer.annotation, let chess = try? Chess(fen: fen) else { return nil }
        annotation.arrows = annotation.arrows.filter { arrow in
            guard let move = chess.legalMoves.first(where: { $0.from.name == arrow.from && $0.to.name == arrow.to }) else { return false }
            let san = MoveText.bare(move.san)
            return answer.sentences.contains { sentence in
                sentence.checks.contains { MoveText.bare($0.san) == san } && isPlayed(san, in: sentence.text, from: chess)
            }
        }
        if let line = annotation.line, position(line.fen) != position(fen) { annotation.line = nil }
        return annotation.arrows.isEmpty && annotation.squares.isEmpty && annotation.line == nil ? nil : annotation
    }

    /// "19.Qd2 Rxf5 20.Bxf5" is a line: only its first move is played from the board. A number has to be the board's own.
    /// A move that the sentence does not write out counts.
    static func isPlayed(_ san: String, in sentence: String, from chess: Chess) -> Bool {
        let parts = MoveText.parts(sentence, pawnMoves: [san])
        var isNamed = false
        for (index, part) in parts.enumerated() where part.san == san {
            isNamed = true
            let isInLine = index > 0 && (parts[index - 1].san != nil
                || index > 1 && parts[index - 1].text.allSatisfy(\.isWhitespace) && parts[index - 2].san != nil)
            if isInLine { continue }
            if let number = MoveText.number(of: part.text), number.move != chess.fullmoves || number.side != chess.turn { continue }
            return true
        }
        return !isNamed
    }

    private static func position(_ fen: String) -> [Substring] { Array(fen.split(separator: " ").prefix(4)) }
}
