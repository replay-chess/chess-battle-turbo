import Foundation
import RCChess
import RCData

/// Why the server refused a command (docs/native/analysis/03 §9). A code this build does not know keeps its text.
public struct AckCode: RawRepresentable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    private init(_ raw: String) { rawValue = raw }

    public static let unauthorized = Self("unauthorized")
    public static let notMember = Self("not_member")
    public static let paywall = Self("paywall")
    public static let forbidden = Self("forbidden")
    public static let notFound = Self("not_found")
    public static let phase = Self("phase")
    public static let ended = Self("ended")
    public static let notYourTurn = Self("not_your_turn")
    public static let illegal = Self("illegal")
    public static let promotionRequired = Self("promotion_required")
    public static let stalePly = Self("stale_ply")
    public static let noOffer = Self("no_offer")
    public static let drawCooldown = Self("draw_cooldown")
    public static let notAllowed = Self("not_allowed")
    public static let expired = Self("expired")
    public static let rateLimited = Self("rate_limited")
    public static let draining = Self("draining")
    public static let alreadyInGame = Self("already_in_game")
    /// Arenas: the person has not joined.
    public static let notParticipant = Self("not_participant")
    /// Online play is closed for work.
    public static let maintenance = Self("maintenance")
    public static let `internal` = Self("internal")
}

public struct AckError: Hashable, Sendable {
    public var code: AckCode
    public var message: String?
    /// The server's state of the game, when the command did not fit it.
    public var state: GameState?
    public var retryAfterMs: Milliseconds?
    public var canOfferAtPly: Int?
    /// The whole answer, for fields only one command has.
    public var body: JSONValue

    public init(
        _ code: AckCode, message: String? = nil, state: GameState? = nil, retryAfterMs: Milliseconds? = nil,
        canOfferAtPly: Int? = nil, body: JSONValue = .null
    ) {
        self.code = code
        self.message = message
        self.state = state
        self.retryAfterMs = retryAfterMs
        self.canOfferAtPly = canOfferAtPly
        self.body = body
    }
}

/// The answer to a command: `{ ok: true, … }` or `{ ok: false, code, … }`.
public enum Ack: Hashable, Sendable {
    case ok(JSONValue)
    case refused(AckError)

    public init(_ body: JSONValue) {
        if body["ok"]?.boolValue == true {
            self = .ok(body)
        } else {
            self = .refused(AckError(
                AckCode(rawValue: body["code"]?.stringValue ?? "internal"),
                message: body["message"]?.stringValue,
                state: body["state"].flatMap { try? $0.decode(GameState.self) },
                retryAfterMs: body["retryAfterMs"]?.doubleValue.map { Milliseconds($0.rounded(.up)) },
                canOfferAtPly: body["canOfferAtPly"]?.intValue,
                body: body))
        }
    }

    public static func refused(_ code: AckCode) -> Ack { .refused(AckError(code)) }

    public var isOK: Bool { if case .ok = self { true } else { false } }
    public var body: JSONValue {
        switch self {
        case .ok(let v): v
        case .refused(let e): e.body
        }
    }
}

/// The part of a positive `game:move` answer the game needs.
struct MoveAckFields: Decodable {
    var seq: Int?
    var ply: Int?
    var clocks: Clocks?
}
