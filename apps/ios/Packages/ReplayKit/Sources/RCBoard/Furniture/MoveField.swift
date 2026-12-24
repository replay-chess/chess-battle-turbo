import RCChess
import RCDesign
import SwiftUI

/// Typing a move, for people who use VoiceOver or a switch (`05` §14.2). Show it under the board when
/// `\.accessibilityVoiceOverEnabled` is on.
public struct RCMoveField: View {
    private let fen: String
    private let onMove: @MainActor (BoardMove) -> Void
    @State private var text = ""
    @State private var problem: String?

    public init(fen: String, onMove: @escaping @MainActor (BoardMove) -> Void) {
        self.fen = fen
        self.onMove = onMove
    }

    public var body: some View {
        RCField("Type a move", hint: "For example Nf3, exd5 or O-O.", error: problem) {
            HStack(spacing: RCSpacing.s8) {
                RCTextField("Nf3", text: $text)
                    .autocorrectionDisabled()
                    .submitLabel(.send)
                    .onSubmit(play)
                RCButton("Play", action: play)
            }
        }
        .onChange(of: text) { problem = nil }
    }

    private func play() {
        guard !text.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        guard let move = Self.move(text, in: fen) else {
            problem = "That is not a legal move here."
            return
        }
        text = ""
        onMove(move)
    }

    /// Reads "Nf3", "nf3", "e2e4", "e2-e4", "0-0" and "e8=Q".
    nonisolated static func move(_ text: String, in fen: String) -> BoardMove? {
        guard var chess = try? Chess(fen: fen) else { return nil }
        let typed = text.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "0", with: "O")
        if let move = BoardMove(uci: typed), chess.legalUCIMoves.contains(move) { return move }
        for candidate in [typed, typed.prefix(1).uppercased() + typed.dropFirst()] {
            if let move = chess.play(san: candidate) { return move.squares }
        }
        return nil
    }
}
