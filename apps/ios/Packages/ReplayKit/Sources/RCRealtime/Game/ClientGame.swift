import Foundation
import RCChess
import RCData

// The state of one open game (port of packages/game-core/src/client/reducer.ts). The protocol state of the socket plus
// what only this device knows: the move that waits for its ack, the move that waits for the connection, the premove, the
// viewed ply. `ClientGame.reduce(_:)` in GameReducer.swift is the only thing that changes it.

public enum GameToastKind: String, Hashable, Sendable { case good, warn, info, bad }

/// What a short message on the game screen says. The words are the game feature's (docs/native/analysis/03 §14).
public enum GameToastCode: String, Hashable, Sendable, CaseIterable {
    case illegal, rejected
    case premoveSet = "premove_set"
    case premoveCancelled = "premove_cancelled"
    case drawDeclined = "draw_declined"
    case drawDeclinedSelf = "draw_declined_self"
    case drawCooldown = "draw_cooldown"
    case rematchDeclined = "rematch_declined"
    case rematchExpired = "rematch_expired"
    case rematchAccepted = "rematch_accepted"
    case rematchPaywall = "rematch_paywall"
    case opponentDisconnected = "opp_disconnected"
    case opponentReconnected = "opp_reconnected"
    case reconnected
    case outboxFull = "outbox_full"
    case serverError = "server_error"
    case rateLimited = "rate_limited"
    case draining
    case tookBack = "took_back"
    case engineDeclinedDraw = "engine_declined_draw"
    case engineDrawOffered = "engine_draw_offered"
    case hint
    /// A rated pairing that the pair cap made casual.
    case pairCap = "pair_cap"
    /// Made by the view state, never stored.
    case studyReconnect = "study_reconnect"

    public var kind: GameToastKind {
        switch self {
        case .illegal, .rejected, .serverError: .bad
        case .premoveSet, .opponentDisconnected, .outboxFull, .studyReconnect: .warn
        case .rematchAccepted, .opponentReconnected, .reconnected: .good
        default: .info
        }
    }
}

public struct GameToast: Hashable, Sendable {
    /// Values for the words. Each code uses only its own.
    public struct Params: Hashable, Sendable {
        /// `illegal`: the whole sentence.
        public var text: String?
        /// `illegal`: the rule. `premoveCancelled`: "illegal" or "cancelled". `rematchExpired`: "timeout", "left", "closed",
        /// "unavailable".
        public var reason: String?
        /// `premoveSet`
        public var uci: String?
        /// `reconnected`: the move that was sent.
        public var san: String?
        /// `rejected`: the server's reason.
        public var ackCode: AckCode?
        /// `drawCooldown`, `drawDeclined`
        public var canOfferAtPly: Int?
        /// `opponentDisconnected`: when the game ends without them.
        public var graceEndsAt: Milliseconds?
        /// `rematchAccepted`: the viewer's side.
        public var side: Side?

        public init(
            text: String? = nil, reason: String? = nil, uci: String? = nil, san: String? = nil, ackCode: AckCode? = nil,
            canOfferAtPly: Int? = nil, graceEndsAt: Milliseconds? = nil, side: Side? = nil
        ) {
            self.text = text
            self.reason = reason
            self.uci = uci
            self.san = san
            self.ackCode = ackCode
            self.canOfferAtPly = canOfferAtPly
            self.graceEndsAt = graceEndsAt
            self.side = side
        }
    }

    public var code: GameToastCode
    /// Device time.
    public var at: Milliseconds
    public var params: Params
    public var kind: GameToastKind { code.kind }

    public init(_ code: GameToastCode, at: Milliseconds, _ params: Params = Params()) {
        self.code = code
        self.at = at
        self.params = params
    }
}

public struct SquarePair: Hashable, Sendable {
    public var from: Square
    public var to: Square
    public init(from: Square, to: Square) {
        self.from = from
        self.to = to
    }
}

/// An own move the server has not confirmed yet.
public struct QueuedMove: Hashable, Sendable {
    public var clientMoveId: String
    public var uci: String
    /// Half-moves already played when the move was made; the move becomes `ply` + 1.
    public var ply: Int
    public var san: String
}

public struct Premove: Hashable, Sendable {
    public var uci: String
    public var squares: SquarePair
}

/// What the screen of a bot game adds. Bot games run on the device and use the same `ClientGame`.
public struct BotGameView: Hashable, Sendable {
    public struct Hint: Hashable, Sendable {
        /// 1 or 2
        public var level: Int
        public var text: String
        public var arrow: SquarePair?
        public init(level: Int, text: String, arrow: SquarePair?) {
            self.level = level
            self.text = text
            self.arrow = arrow
        }
    }
    public enum Creating: Hashable, Sendable { case rematch, restart }

    public var thinking = false
    public var hint: Hint?
    public var engineError = false
    /// The game goes on in another window of this app.
    public var otherWindow = false
    public var creating: Creating?
    /// Why the last Rematch or Restart failed, until the next press.
    public var createError: APIError?
    /// True until the device's journal is read: the clocks hide their digits so they never count up.
    public var clocksPending = false

    public init() {}
}

public struct ClientGame: Hashable, Sendable {
    /// What an optimistic command changed, for the way back.
    public struct Optimistic: Hashable, Sendable {
        public struct Previous<Value: Hashable & Sendable>: Hashable, Sendable {
            public var value: Value?
        }
        public var draw: Previous<GameState.DrawOffer>?
        public var drawAnswer: Previous<GameState.DrawOffer>?
        public var rematch: Previous<GameState.Rematch>?
        public var rematchAnswer: Previous<GameState.Rematch>?
        public var ready = false
    }

    public internal(set) var state: GameState
    /// False until the server's answer to the join (or a local game) replaced the first snapshot.
    public internal(set) var joined: Bool
    public internal(set) var connection: RealtimeStatus
    /// When the connection went down. Nil while live and after the rejoin.
    public internal(set) var disconnectedAt: Milliseconds?
    public internal(set) var lastServerMessageAt: Milliseconds
    /// The server said when it restarts.
    public internal(set) var restartingAt: Milliseconds?
    /// Sent, not confirmed.
    public internal(set) var pending: QueuedMove?
    /// Made without a connection, waits for it. At most one.
    public internal(set) var outbox: QueuedMove?
    public internal(set) var premove: Premove?
    public internal(set) var needsSync = false
    public internal(set) var syncFailures = 0
    public internal(set) var serverError = false
    /// The ply shown while the viewer browses the moves. Nil = the live position.
    public internal(set) var view: Int?
    /// The opponent moved while the viewer browsed.
    public internal(set) var flashBackToLive = false
    public internal(set) var selected: Square?
    public internal(set) var promotion: SquarePair?
    /// The square a cancelled promotion's pawn went back to.
    public internal(set) var promotionCancelled: Square?
    public internal(set) var resignOpen = false
    public internal(set) var toast: GameToast?
    /// The game ended while it was open here.
    public internal(set) var sawEnd = false
    /// The game was over before it was opened.
    public internal(set) var alreadyEnded: Bool
    public internal(set) var rematchStarted: String?
    /// This viewer accepted the rematch that made this game.
    public internal(set) var acceptedRematch: Bool
    /// The server refused a rematch for good: the card offers a new challenge instead.
    public internal(set) var rematchClosed = false
    public internal(set) var optimistic = Optimistic()
    /// False right after a snapshot, so the pieces do not all slide.
    public internal(set) var animate = true
    public internal(set) var bot: BotGameView?

    /// `now` is the device's time.
    public init(
        _ state: GameState, joined: Bool = false, connection: RealtimeStatus = .connecting, now: Milliseconds = 0,
        bot: Bool = false, acceptedRematch: Bool = false
    ) {
        self.state = state
        self.joined = joined
        self.connection = connection
        lastServerMessageAt = now
        alreadyEnded = joined && Self.endedLongAgo(state, now: now)
        self.acceptedRematch = acceptedRematch
        self.bot = bot ? BotGameView() : nil
    }

    /// The game ended before this screen could have seen it.
    static func endedLongAgo(_ state: GameState, now: Milliseconds) -> Bool {
        guard state.phase == .ended else { return false }
        if state.rematch != nil { return false }  // an open offer means the players are still here
        guard let at = state.result?.endedAt else { return true }
        return now - at > GameTiming.alreadyEndedAfter
    }

    public var isConnectionDown: Bool { connection == .reconnecting || connection == .offline }
}

/// Times of the game protocol (packages/game-core/src/constants.ts).
public enum GameTiming {
    /// Below this the running clock shows tenths and counts as low.
    public static let lowTime = ClockText.lowTime
    /// The study countdown is enlarged for its last seconds.
    public static let studyLast: Milliseconds = 5_000
    public static let grace: Milliseconds = 30_000
    public static let rematch: Milliseconds = 30_000
    /// After a decline the offerer may offer again this many half-moves later.
    public static let drawCooldownPlies = 4
    public static let alreadyEndedAfter: Milliseconds = 120_000
    public static let syncFailuresForError = 3
    static let clockPingEvery: Duration = .seconds(10)
    static let joinTimeout: Duration = .seconds(15)
    static let joinRetry: Duration = .seconds(2)
    static let moveRateRetries = 3
    static let moveRetryMax: Milliseconds = 1_000
}

/// The commands of a game that go through the optimistic path.
public enum GameCommand: String, Hashable, Sendable {
    case move = "game:move"
    case sync = "game:sync"
    case ready = "study:ready"
    case abort = "game:abort"
    case resign = "game:resign"
    case drawOffer = "draw:offer"
    case drawAccept = "draw:accept"
    case drawDecline = "draw:decline"
    case rematchOffer = "rematch:offer"
    case rematchAccept = "rematch:accept"
    case rematchDecline = "rematch:decline"
    case rematchCancel = "rematch:cancel"
}

/// What the controller must do after a step.
public enum GameEffect: Hashable, Sendable {
    case send(GameCommand, JSONValue)
    case sync
    /// Open the rematch. `accepted`: this viewer accepted it, so the new game does not say that somebody did.
    case open(ref: String, accepted: Bool)
}

public enum GameAction: Hashable, Sendable {
    public enum ReplaceReason: Hashable, Sendable { case join, sync, snapshot, local }

    case replace(GameState, ReplaceReason)
    case event(GameEvent)
    case move(uci: String, clientMoveId: String, serverNow: Milliseconds)
    case moveAck(clientMoveId: String, Ack)
    case moveTimeout(clientMoveId: String)
    case illegal(SquarePair)
    case premove(uci: String)
    /// `byUser`: the viewer took it back, so a message says so.
    case clearPremove(byUser: Bool)
    case connection(RealtimeStatus)
    case syncFailed
    case view(ply: Int?)
    case select(Square?)
    case openPromotion(SquarePair)
    case closePromotion(cancelled: Bool)
    case resignSheet(open: Bool)
    case clearToast
    case toast(GameToastCode, GameToast.Params = GameToast.Params())
    case offerDraw
    case answerDraw(accept: Bool)
    case offerRematch(serverNow: Milliseconds)
    case answerRematch(accept: Bool)
    case cancelRematch
    case ready
    case confirmResign
    case abort
    case ack(GameCommand, Ack)
    case bot(BotGameView)
}
