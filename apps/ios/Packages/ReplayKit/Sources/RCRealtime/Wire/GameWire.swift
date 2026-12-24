import Foundation
import RCChess
import RCData

// The shapes of one game on the wire (packages/contracts/src/socket/game.ts, protocol 2). `GET /api/games/{ref}` answers
// with the same `GameState`. Fields this build does not know are ignored; a value it does not know becomes `.unknown`.

public enum GamePhase: String, UnknownDecodable {
    case waiting, study
    case firstMove = "first_move"
    case playing, ended
    case unknown
}

public enum LiveGameMode: String, UnknownDecodable {
    case bot = "BOT"
    case friend = "FRIEND"
    case online = "ONLINE"
    case tournament = "TOURNAMENT"
    case unknown
}

/// Who cancelled a cancelled game: a side, the first-move timer, the clean-up of old games, or a player who never came.
public enum AbortedBy: String, UnknownDecodable {
    case white = "w"
    case black = "b"
    case timeout, stale
    case noShow = "no_show"
    case unknown
}

public struct StudyInfo: Codable, Hashable, Sendable {
    public var endsAt: Milliseconds
    public var ready: BySide<Bool>

    public init(endsAt: Milliseconds, ready: BySide<Bool>) {
        self.endsAt = endsAt
        self.ready = ready
    }
}

public struct FirstMoveInfo: Codable, Hashable, Sendable {
    public var side: Side
    public var deadlineAt: Milliseconds

    public init(side: Side, deadlineAt: Milliseconds) {
        self.side = side
        self.deadlineAt = deadlineAt
    }
}

/// The clocks stand still while the server restarts.
public struct FrozenInfo: Codable, Hashable, Sendable {
    public var since: Milliseconds
    public init(since: Milliseconds) { self.since = since }
}

/// A seat of the game.
public struct GamePlayer: Codable, Hashable, Sendable {
    public var ref: String?
    public var displayName: String
    public var initials: String
    public var avatarUrl: String?
    public var rating: Int?
    public var isBot: Bool
    public var online: Bool
    /// While the player is away: when the game ends without them.
    public var graceEndsAt: Milliseconds?
    public var ready: Bool?
    /// Fewer than five rated games: shown as "1184?".
    public var provisional: Bool?

    public init(
        ref: String?, displayName: String, initials: String, avatarUrl: String? = nil, rating: Int? = nil, isBot: Bool = false,
        online: Bool = true, graceEndsAt: Milliseconds? = nil, ready: Bool? = nil, provisional: Bool? = nil
    ) {
        self.ref = ref
        self.displayName = displayName
        self.initials = initials
        self.avatarUrl = avatarUrl
        self.rating = rating
        self.isBot = isBot
        self.online = online
        self.graceEndsAt = graceEndsAt
        self.ready = ready
        self.provisional = provisional
    }
}

/// The famous position a game starts from.
public struct GamePosition: Codable, Hashable, Sendable {
    public var name: String
    public var event: String?
    public var year: Int?
    public var sideToMove: Side
    /// "after 9…b5"
    public var afterLabel: String?
    public var legendSide: Side?

    public init(name: String, event: String?, year: Int?, sideToMove: Side, afterLabel: String?, legendSide: Side?) {
        self.name = name
        self.event = event
        self.year = year
        self.sideToMove = sideToMove
        self.afterLabel = afterLabel
        self.legendSide = legendSide
    }
}

/// The moves before the game's start position ("Game starts here").
public struct GamePrefix: Codable, Hashable, Sendable {
    /// SAN, separated by spaces.
    public var sans: String
    public var startMoveNo: Int
    public var startsBlack: Bool

    public init(sans: String = "", startMoveNo: Int = 1, startsBlack: Bool = false) {
        self.sans = sans
        self.startMoveNo = startMoveNo
        self.startsBlack = startsBlack
    }
}

public struct GameResult: Codable, Hashable, Sendable {
    public var winner: Side?
    /// Nil: a way to end that this build does not know.
    public var method: EndMethod?
    public var ply: Int
    public var endedAt: Milliseconds
    public var abortedBy: AbortedBy?

    public init(winner: Side?, method: EndMethod?, ply: Int, endedAt: Milliseconds, abortedBy: AbortedBy? = nil) {
        self.winner = winner
        self.method = method
        self.ply = ply
        self.endedAt = endedAt
        self.abortedBy = abortedBy
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        winner = try c.decodeIfPresent(Side.self, forKey: .winner)
        method = c.optional(.method)
        ply = try c.value(.ply, or: 0)
        endedAt = try c.decode(Milliseconds.self, forKey: .endedAt)
        abortedBy = c.optional(.abortedBy)
    }
}

/// What the viewer's rating wins or loses with each result of a rated game.
public struct GameStakes: Codable, Hashable, Sendable {
    public var win: Int
    public var draw: Int
    public var loss: Int

    public init(win: Int, draw: Int, loss: Int) {
        self.win = win
        self.draw = draw
        self.loss = loss
    }
}

/// The arena strip of a tournament game.
public struct GameTournament: Codable, Hashable, Sendable {
    public var slug: String
    public var name: String
    public var endsAt: Milliseconds
    /// No new pairings any more; this game still counts.
    public var arenaClosed: Bool
    public var place: Int?
    public var of: Int
    public var points: Int?
    public var fire: Bool

    public init(slug: String, name: String, endsAt: Milliseconds, arenaClosed: Bool, place: Int?, of: Int, points: Int?, fire: Bool) {
        self.slug = slug
        self.name = name
        self.endsAt = endsAt
        self.arenaClosed = arenaClosed
        self.place = place
        self.of = of
        self.points = points
        self.fire = fire
    }
}

/// The whole game as one viewer may see it.
public struct GameState: Codable, Hashable, Sendable {
    public struct TimeControlInfo: Codable, Hashable, Sendable {
        public var initialMs: Milliseconds
        public var incrementMs: Milliseconds
        /// "5+3"
        public var label: String

        public init(initialMs: Milliseconds, incrementMs: Milliseconds, label: String) {
            self.initialMs = initialMs
            self.incrementMs = incrementMs
            self.label = label
        }

        public var setting: ClockSetting { ClockSetting(initialSeconds: initialMs / 1000, incrementSeconds: incrementMs / 1000) }
    }
    public struct Header: Codable, Hashable, Sendable {
        public var left: String
        public var right: String
        public init(left: String, right: String) {
            self.left = left
            self.right = right
        }
    }
    public enum Role: String, UnknownDecodable { case player, spectator, unknown }
    public struct Viewer: Codable, Hashable, Sendable {
        public var role: Role
        public var color: Side?
        public init(role: Role, color: Side? = nil) {
            self.role = role
            self.color = color
        }
    }
    public struct DrawOffer: Codable, Hashable, Sendable {
        public var by: Side
        public var ply: Int
        public init(by: Side, ply: Int) {
            self.by = by
            self.ply = ply
        }
    }
    public struct Rematch: Codable, Hashable, Sendable {
        public var by: Side
        public var expiresAt: Milliseconds
        public var offersUsed: Int
        public init(by: Side, expiresAt: Milliseconds, offersUsed: Int) {
            self.by = by
            self.expiresAt = expiresAt
            self.offersUsed = offersUsed
        }
    }
    public struct Bot: Codable, Hashable, Sendable {
        public var elo: Int
        public var name: String
        public init(elo: Int, name: String) {
            self.elo = elo
            self.name = name
        }
    }

    public var ref: String
    public var seq: Int
    public var serverNow: Milliseconds
    public var mode: LiveGameMode
    public var rated: Bool
    public var timeClass: GameSpeed
    /// Nil = no clocks.
    public var tc: TimeControlInfo?
    public var header: Header
    public var position: GamePosition?
    public var startFen: String
    /// Half-moves before `startFen`.
    public var startPly: Int
    public var prefix: GamePrefix
    /// UCI moves from `startFen`, separated by spaces.
    public var moves: String
    /// What the mover had left after each move. Empty without clocks.
    public var clocksMs: [Milliseconds]
    public var fen: String
    public var turn: Side
    public var inCheck: Bool
    public var phase: GamePhase
    public var study: StudyInfo?
    public var firstMove: FirstMoveInfo?
    public var clocks: Clocks
    public var frozen: FrozenInfo?
    public var players: BySide<GamePlayer>
    public var you: Viewer
    public var drawOffer: DrawOffer?
    public var canOfferAtPly: BySide<Int>
    public var rematch: Rematch?
    public var spectators: Int
    public var result: GameResult?
    public var bot: Bot?
    /// The game this one is a rematch of.
    public var rematchOf: String?
    public var stakes: GameStakes?
    public var tournament: GameTournament?
    /// A friend game that waits for a friend who opened the link: when the server cancels it.
    public var staleAt: Milliseconds?
    /// Friend games: the side that joined through the link.
    public var friendSide: Side?

    public init(
        ref: String, seq: Int = 0, serverNow: Milliseconds, mode: LiveGameMode, rated: Bool = false, timeClass: GameSpeed,
        tc: TimeControlInfo?, header: Header, position: GamePosition? = nil, startFen: String, startPly: Int,
        prefix: GamePrefix = GamePrefix(), moves: String = "", clocksMs: [Milliseconds] = [], fen: String, turn: Side,
        inCheck: Bool = false, phase: GamePhase, study: StudyInfo? = nil, firstMove: FirstMoveInfo? = nil, clocks: Clocks,
        frozen: FrozenInfo? = nil, players: BySide<GamePlayer>, you: Viewer, drawOffer: DrawOffer? = nil,
        canOfferAtPly: BySide<Int> = BySide(w: 0, b: 0), rematch: Rematch? = nil, spectators: Int = 0,
        result: GameResult? = nil, bot: Bot? = nil, rematchOf: String? = nil, stakes: GameStakes? = nil,
        tournament: GameTournament? = nil, staleAt: Milliseconds? = nil, friendSide: Side? = nil
    ) {
        self.ref = ref
        self.seq = seq
        self.serverNow = serverNow
        self.mode = mode
        self.rated = rated
        self.timeClass = timeClass
        self.tc = tc
        self.header = header
        self.position = position
        self.startFen = startFen
        self.startPly = startPly
        self.prefix = prefix
        self.moves = moves
        self.clocksMs = clocksMs
        self.fen = fen
        self.turn = turn
        self.inCheck = inCheck
        self.phase = phase
        self.study = study
        self.firstMove = firstMove
        self.clocks = clocks
        self.frozen = frozen
        self.players = players
        self.you = you
        self.drawOffer = drawOffer
        self.canOfferAtPly = canOfferAtPly
        self.rematch = rematch
        self.spectators = spectators
        self.result = result
        self.bot = bot
        self.rematchOf = rematchOf
        self.stakes = stakes
        self.tournament = tournament
        self.staleAt = staleAt
        self.friendSide = friendSide
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ref = try c.decode(String.self, forKey: .ref)
        seq = try c.value(.seq, or: 0)
        serverNow = try c.decode(Milliseconds.self, forKey: .serverNow)
        mode = try c.decode(LiveGameMode.self, forKey: .mode)
        rated = try c.value(.rated, or: false)
        tc = try c.decodeIfPresent(TimeControlInfo.self, forKey: .tc)
        timeClass = c.optional(.timeClass) ?? .of(tc?.setting)
        header = try c.value(.header, or: Header(left: "", right: ""))
        position = c.optional(.position)
        startFen = try c.decode(String.self, forKey: .startFen)
        startPly = try c.decode(Int.self, forKey: .startPly)
        prefix = try c.value(.prefix, or: GamePrefix())
        moves = try c.value(.moves, or: "")
        clocksMs = try c.value(.clocksMs, or: [])
        fen = try c.decode(String.self, forKey: .fen)
        turn = try c.decode(Side.self, forKey: .turn)
        inCheck = try c.value(.inCheck, or: false)
        phase = try c.decode(GamePhase.self, forKey: .phase)
        study = try c.decodeIfPresent(StudyInfo.self, forKey: .study)
        firstMove = try c.decodeIfPresent(FirstMoveInfo.self, forKey: .firstMove)
        clocks = try c.decode(Clocks.self, forKey: .clocks)
        frozen = try c.decodeIfPresent(FrozenInfo.self, forKey: .frozen)
        players = try c.decode(BySide<GamePlayer>.self, forKey: .players)
        you = try c.decode(Viewer.self, forKey: .you)
        drawOffer = try c.decodeIfPresent(DrawOffer.self, forKey: .drawOffer)
        canOfferAtPly = try c.value(.canOfferAtPly, or: BySide(w: 0, b: 0))
        rematch = try c.decodeIfPresent(Rematch.self, forKey: .rematch)
        spectators = try c.value(.spectators, or: 0)
        result = try c.decodeIfPresent(GameResult.self, forKey: .result)
        bot = c.optional(.bot)
        rematchOf = c.optional(.rematchOf)
        stakes = c.optional(.stakes)
        tournament = c.optional(.tournament)
        staleAt = c.optional(.staleAt)
        friendSide = c.optional(.friendSide)
    }

    /// The viewer's side. Nil for a spectator.
    public var mySide: Side? { you.role == .player ? you.color : nil }
    public var moveList: [String] { ChessRules.splitMoves(moves) }
    /// Half-moves played before the next move, counted from the start of chess (`startPly` + moves): the `ply` of the wire.
    public var absolutePly: Int { startPly + moveList.count }
}

/// One row of the "watch a live game" list.
public struct LiveGameCard: Codable, Hashable, Sendable, Identifiable {
    public struct Player: Codable, Hashable, Sendable {
        public var name: String
        public var rating: Int?
        public init(name: String, rating: Int?) {
            self.name = name
            self.rating = rating
        }
    }
    public var ref: String
    public var mode: LiveGameMode
    public var timeClass: GameSpeed?
    public var tcLabel: String
    public var white: Player
    public var black: Player
    public var ply: Int
    public var spectators: Int
    public var startedAt: Milliseconds
    public var id: String { ref }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ref = try c.decode(String.self, forKey: .ref)
        mode = try c.decode(LiveGameMode.self, forKey: .mode)
        timeClass = c.optional(.timeClass)
        tcLabel = try c.value(.tcLabel, or: "")
        white = try c.decode(Player.self, forKey: .white)
        black = try c.decode(Player.self, forKey: .black)
        ply = try c.value(.ply, or: 0)
        spectators = try c.value(.spectators, or: 0)
        startedAt = try c.value(.startedAt, or: 0)
    }
}
