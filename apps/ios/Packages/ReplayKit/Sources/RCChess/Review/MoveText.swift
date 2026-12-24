/// Finds the moves in a sentence of the coach: "19.Qd2 lets Black play Rxf5." The web's `SanText`.
public enum MoveText {
    public struct Part: Hashable, Sendable {
        /// As written: "19.Qd2".
        public var text: String
        /// The move alone, without its number, "+" and "#": "Qd2". Nil for plain words.
        public var san: String?

        public init(_ text: String, san: String? = nil) {
            self.text = text
            self.san = san
        }
    }

    /// The sentence in order, cut at its moves.
    /// - Parameter pawnMoves: "b3" reads like a square. It counts as a move only with a number, or when it is in this set.
    public static func parts(_ sentence: String, pawnMoves: Set<String> = []) -> [Part] {
        var parts: [Part] = []
        var start = sentence.startIndex
        func words(until end: String.Index) {
            if start < end { parts.append(Part(String(sentence[start..<end]))) }
        }
        for match in sentence.matches(of: move) {
            guard !isLetterOrDigit(before: match.range.lowerBound, in: sentence) else { continue }
            let text = String(match.output)
            let san = bare(text)
            if isPawnSquare(text), !pawnMoves.contains(san) { continue }
            words(until: match.range.lowerBound)
            parts.append(Part(text, san: san))
            start = match.range.upperBound
        }
        words(until: sentence.endIndex)
        return parts
    }

    /// "19…Rxf5+" → "Rxf5"
    public static func bare(_ text: String) -> String {
        let withoutNumber = text.drop { $0.isNumber || $0 == "." || $0 == "…" || $0 == " " }
        return String(withoutNumber.prefix { $0 != "+" && $0 != "#" })
    }

    /// The number and the side in front of a move: "19." is White's move 19, "19…" and "19..." Black's.
    public static func number(of text: String) -> (move: Int, side: Side)? {
        let digits = text.prefix { $0.isNumber }
        guard let move = Int(digits) else { return nil }
        let rest = text[digits.endIndex...]
        return (move, rest.hasPrefix("…") || rest.hasPrefix("...") ? .black : .white)
    }

    // A `Regex` cannot be shared between threads, so each search has its own.
    private static var move: Regex<Substring> {
        #/(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?(?:O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8](?:=[QRBN])?)[+#]?(?![A-Za-z0-9])/#
    }

    private static func isLetterOrDigit(before index: String.Index, in text: String) -> Bool {
        guard index > text.startIndex else { return false }
        let last = text[text.index(before: index)]
        return last.isASCII && (last.isLetter || last.isNumber)
    }

    private static func isPawnSquare(_ text: String) -> Bool {
        let move = text.prefix { $0 != "+" && $0 != "#" }
        return move.count == 2 && move.first?.isNumber == false
    }
}
