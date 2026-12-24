import Foundation

/// A game as PGN text, the same bytes as the web's download.
public struct PGN: Hashable, Sendable {
    public enum Event: String, Hashable, Sendable {
        case bot = "Bot game"
        case friend = "Friend game"
        case online = "Online game"
        case tournament = "Tournament game"
    }

    public var ref: String
    public var event: Event
    /// When the game started, in milliseconds since 1970.
    public var date: Milliseconds
    public var white: String
    public var black: String
    public var startFEN: String
    /// UCI
    public var moves: [String]
    /// What the mover had left after each move; empty without a clock.
    public var clocks: [Milliseconds]
    public var clock: ClockSetting?
    /// How the game ended. Nil while it goes on.
    public var method: EndMethod?
    public var winner: Side?
    public var eco: String?
    public var opening: String?
    /// Only when the ratings are shown.
    public var whiteElo: Int?
    public var blackElo: Int?
    public var site: String

    public init(
        ref: String, event: Event, date: Milliseconds, white: String, black: String, startFEN: String = FEN.initial,
        moves: [String], clocks: [Milliseconds] = [], clock: ClockSetting?, method: EndMethod?, winner: Side? = nil,
        eco: String? = nil, opening: String? = nil, whiteElo: Int? = nil, blackElo: Int? = nil,
        site: String = "https://playchess.tech"
    ) {
        self.ref = ref
        self.event = event
        self.date = date
        self.white = white
        self.black = black
        self.startFEN = startFEN
        self.moves = moves
        self.clocks = clocks
        self.clock = clock
        self.method = method
        self.winner = winner
        self.eco = eco
        self.opening = opening
        self.whiteElo = whiteElo
        self.blackElo = blackElo
        self.site = site
    }

    /// The whole file. Throws when a move is not legal.
    public func text() throws(ChessRules.ReplayError) -> String {
        let header = tags.map { "[\($0) \"\(Self.escaped($1))\"]" }.joined(separator: "\n")
        return "\(header)\n\n\(Self.wrapped(try moveTexts() + [result]))\n"
    }

    /// "1-0", "0-1", "1/2-1/2" or "*"
    public var result: String {
        guard let method, method != .aborted else { return "*" }
        return switch winner {
        case .white: "1-0"
        case .black: "0-1"
        case nil: "1/2-1/2"
        }
    }

    var termination: String? {
        switch method {
        case nil: nil
        case .timeout, .timeoutVsInsufficient: "Time forfeit"
        case .abandoned, .aborted: "Abandoned"
        default: "Normal"
        }
    }

    private var tags: [(String, String)] {
        var tags = [
            ("Event", "Replay Chess · \(event.rawValue)"), ("Site", "\(site)/game/\(ref)"), ("Date", Self.day(date)),
            ("White", white), ("Black", black), ("Result", result),
            ("TimeControl", clock.map { "\($0.initialSeconds)+\($0.incrementSeconds)" } ?? "-"),
        ]
        if let termination { tags.append(("Termination", termination)) }
        if !FEN.isInitial(startFEN) { tags += [("SetUp", "1"), ("FEN", startFEN)] }
        if let eco, !eco.isEmpty { tags.append(("ECO", eco)) }
        if let opening, !opening.isEmpty { tags.append(("Opening", opening)) }
        if let whiteElo { tags.append(("WhiteElo", "\(whiteElo)")) }
        if let blackElo { tags.append(("BlackElo", "\(blackElo)")) }
        return tags
    }

    /// One text per move: "10. Nxb5 {[%clk 0:04:58.3]}", "10... Nbd7 {[%clk 0:04:51.0]}".
    private func moveTexts() throws(ChessRules.ReplayError) -> [String] {
        let sans = try ChessRules.replay(startFEN: startFEN, moves: moves).sans
        let hasClocks = clocks.count == sans.count
        var number = FEN.fullmove(startFEN)
        var side = FEN.sideToMove(startFEN)
        return sans.enumerated().map { index, san in
            defer {
                if side == .black { number += 1 }
                side = side.opposite
            }
            var text = san
            // Black's number is repeated at the start and after a comment.
            if side == .white {
                text = "\(number). \(san)"
            } else if index == 0 || hasClocks {
                text = "\(number)... \(san)"
            }
            return hasClocks ? "\(text) {[%clk \(Self.clockText(clocks[index]))]}" : text
        }
    }

    /// "0:04:58.3", rounded down.
    static func clockText(_ time: Milliseconds) -> String {
        let tenths = max(0, time) / 100
        let seconds = tenths / 10
        return "\(seconds / 3600):\(two(seconds / 60 % 60)):\(two(seconds % 60)).\(tenths % 10)"
    }

    private static func two(_ number: Int) -> String { number < 10 ? "0\(number)" : "\(number)" }

    /// "2026.11.20", in UTC.
    private static func day(_ time: Milliseconds) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let day = calendar.dateComponents(
            [.year, .month, .day], from: Date(timeIntervalSince1970: Double(time) / 1000))
        return "\(day.year ?? 0).\(two(day.month ?? 0)).\(two(day.day ?? 0))"
    }

    private static func escaped(_ text: String) -> String {
        text.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
    }

    /// Lines of at most 80 characters. A move stays together with its number and its clock.
    private static func wrapped(_ texts: [String]) -> String {
        var lines: [String] = []
        for text in texts {
            if let last = lines.last, last.count + 1 + text.count <= 80 {
                lines[lines.count - 1] = "\(last) \(text)"
            } else {
                lines.append(text)
            }
        }
        return lines.joined(separator: "\n")
    }
}
