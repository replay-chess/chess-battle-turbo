/// Help the member took in a bot game.
public struct BotAssists: Codable, Hashable, Sendable {
    /// Hint levels shown.
    public var hints: Int
    public var undos: Int

    public init(hints: Int = 0, undos: Int = 0) {
        self.hints = hints
        self.undos = undos
    }
}

/// The end of a game on this device.
public struct LocalGameEnd: Codable, Hashable, Sendable {
    /// Nil for a draw and for an aborted game.
    public var winner: Side?
    public var method: EndMethod
    /// Half-moves since the first move of the game the start position comes from.
    public var ply: Int
    public var at: Milliseconds
    public var abortedBy: Side?

    public init(winner: Side?, method: EndMethod, ply: Int, at: Milliseconds, abortedBy: Side? = nil) {
        self.winner = winner
        self.method = method
        self.ply = ply
        self.at = at
        self.abortedBy = abortedBy
    }
}

/// A bot game as the server knows it, or a new one that lives on this device only.
public struct BotGameSnapshot: Codable, Hashable, Sendable {
    public var ref: String
    public var startFEN: String
    /// The member's side.
    public var human: Side
    /// Nil: the ladder's own default.
    public var botElo: Int?
    /// Nil: no clock.
    public var clock: ClockSetting?
    /// The number of changes the server has seen.
    public var rev: Int
    /// UCI, from the start position.
    public var moves: [String]
    /// What the mover had left after each move; empty without a clock.
    public var clocksAfterMoves: [Milliseconds]
    /// What each side has left now; nil: as `clocksAfterMoves` says.
    public var remaining: Clocks?
    /// Time left to look at the position before the first move.
    public var study: Milliseconds?
    /// Set when the server says that the game is over.
    public var end: LocalGameEnd?
    /// A game from a legend's position: hints and undo are off until the member turns them on.
    public var isLegend: Bool
    /// False for a member's game on this device only: nothing is sent.
    public var isOnServer: Bool

    public init(
        ref: String, startFEN: String = FEN.initial, human: Side, botElo: Int? = nil, clock: ClockSetting? = nil,
        rev: Int = 0, moves: [String] = [], clocksAfterMoves: [Milliseconds] = [], remaining: Clocks? = nil,
        study: Milliseconds? = nil, end: LocalGameEnd? = nil, isLegend: Bool = false, isOnServer: Bool = true
    ) {
        self.ref = ref
        self.startFEN = startFEN
        self.human = human
        self.botElo = botElo
        self.clock = clock
        self.rev = rev
        self.moves = moves
        self.clocksAfterMoves = clocksAfterMoves
        self.remaining = remaining
        self.study = study
        self.end = end
        self.isLegend = isLegend
        self.isOnServer = isOnServer
    }
}

/// The body of `POST /api/games/{ref}/checkpoint`, with the wire's names.
public struct BotGameCheckpoint: Codable, Hashable, Sendable {
    public var rev: Int
    public var moves: [String]
    public var clocksMs: [Milliseconds]
    public var assists: BotAssists
}

/// The body of `POST /api/games/{ref}/complete`, with the wire's names.
public struct BotGameCompletion: Codable, Hashable, Sendable {
    public enum Result: String, Codable, Hashable, Sendable {
        case white = "w"
        case black = "b"
        case draw, aborted

        public var winner: Side? {
            switch self {
            case .white: .white
            case .black: .black
            case .draw, .aborted: nil
            }
        }
    }

    public struct FinalClocks: Codable, Hashable, Sendable {
        public var w: Milliseconds
        public var b: Milliseconds
    }

    public var rev: Int
    public var moves: [String]
    public var clocksMs: [Milliseconds]
    public var result: Result
    public var method: EndMethod
    public var assists: BotAssists
    /// Milliseconds since 1970.
    public var endedAtClient: Milliseconds
    /// Both clocks as the game ended; timed games only.
    public var finalClocksMs: FinalClocks?
}

/// A bot game on this device's disk, written after every change. The JSON is the web's.
public struct BotGameJournal: Hashable, Sendable {
    /// The clock that was running when the journal was written.
    public struct Running: Codable, Hashable, Sendable {
        public var side: Side
        /// Valid only for the position after this many moves.
        public var ply: Int
        public var ms: Milliseconds
    }

    public var rev: Int
    public var moves: [String]
    public var clocksMs: [Milliseconds]
    public var startedAt: Milliseconds
    public var assists: BotAssists
    public var updatedAt: Milliseconds
    public var running: Running?
    /// The game is over and the server has to hear of it.
    public var pendingComplete: BotGameCompletion?
    /// The server has the end.
    public var completeAcked: Bool
    /// How a game that is only on this device started. The server knows it for the others.
    public var deviceGame: BotGameSnapshot?

    public init(
        rev: Int, moves: [String], clocksMs: [Milliseconds], startedAt: Milliseconds,
        assists: BotAssists = BotAssists(),
        updatedAt: Milliseconds, running: Running? = nil, pendingComplete: BotGameCompletion? = nil,
        completeAcked: Bool = false, deviceGame: BotGameSnapshot? = nil
    ) {
        self.rev = rev
        self.moves = moves
        self.clocksMs = clocksMs
        self.startedAt = startedAt
        self.assists = assists
        self.updatedAt = updatedAt
        self.running = running
        self.pendingComplete = pendingComplete
        self.completeAcked = completeAcked
        self.deviceGame = deviceGame
    }

    /// The journal is used when it is newer than the server's game. At the same number it wins when it knows a running
    /// clock or the end of the game, which the server's copy of that number does not.
    public func isNewer(than serverRev: Int) -> Bool {
        rev > serverRev || (rev == serverRev && (running != nil || pendingComplete != nil))
    }
}

extension BotGameJournal: Codable {
    private enum CodingKeys: String, CodingKey {
        case v, rev, moves, clocksMs, startedAt, assists, updatedAt, running, pendingComplete, completeAcked, deviceGame
    }

    /// Refuses anything malformed: the server's game is used then. A bad `running` alone is ignored.
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let version = try container.decode(Int.self, forKey: .v)
        let running = try? container.decodeIfPresent(Running.self, forKey: .running)
        self.init(
            rev: try container.decode(Int.self, forKey: .rev),
            moves: try container.decode([String].self, forKey: .moves),
            clocksMs: try container.decode([Milliseconds].self, forKey: .clocksMs),
            startedAt: try container.decode(Milliseconds.self, forKey: .startedAt),
            assists: try container.decode(BotAssists.self, forKey: .assists),
            updatedAt: try container.decode(Milliseconds.self, forKey: .updatedAt),
            running: running.flatMap { $0.ply >= 0 && $0.ms >= 0 ? $0 : nil },
            pendingComplete: try container.decodeIfPresent(BotGameCompletion.self, forKey: .pendingComplete),
            completeAcked: try container.decodeIfPresent(Bool.self, forKey: .completeAcked) ?? false,
            deviceGame: try container.decodeIfPresent(BotGameSnapshot.self, forKey: .deviceGame))
        guard version == 1, rev >= 0, moves.allSatisfy({ UCIMove($0) != nil }) else {
            throw DecodingError.dataCorrupted(
                .init(codingPath: container.codingPath, debugDescription: "Not a journal"))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(1, forKey: .v)
        try container.encode(rev, forKey: .rev)
        try container.encode(moves, forKey: .moves)
        try container.encode(clocksMs, forKey: .clocksMs)
        try container.encode(startedAt, forKey: .startedAt)
        try container.encode(assists, forKey: .assists)
        try container.encode(updatedAt, forKey: .updatedAt)
        try container.encodeIfPresent(running, forKey: .running)
        try container.encodeIfPresent(pendingComplete, forKey: .pendingComplete)
        if completeAcked { try container.encode(true, forKey: .completeAcked) }
        try container.encodeIfPresent(deviceGame, forKey: .deviceGame)
    }
}
