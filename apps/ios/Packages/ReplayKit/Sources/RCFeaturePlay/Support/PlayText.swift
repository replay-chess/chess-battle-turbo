import Foundation
import RCBoard
import RCChess
import RCData
import RCRealtime

extension TimeControl {
    var setting: ClockSetting { ClockSetting(initialSeconds: minutes * 60, incrementSeconds: increment) }
    var pool: RatingPool { setting.speed.pool ?? .blitz }
    /// "Blitz 5+3"
    var poolLabel: String { "\(pool.name) \(rawValue)" }
    /// What both clocks show before the game.
    var startFace: RCClockFace { .idle(minutes * 60_000) }
}

extension RatingPool {
    var timeClass: TimeClass {
        switch self {
        case .bullet: .bullet
        case .blitz: .blitz
        case .rapid: .rapid
        }
    }
}

extension ClockSeconds {
    var setting: ClockSetting { ClockSetting(initialSeconds: initialSeconds, incrementSeconds: incrementSeconds) }
}

extension Side {
    /// "White"
    var title: String { self == .white ? "White" : "Black" }
    /// "White to move"
    var toMove: String { "\(title) to move" }
}

extension ColorChoice {
    var side: Side? {
        switch self {
        case .white: .white
        case .black: .black
        case .random: nil
        }
    }

    init(_ side: Side) { self = side == .white ? .white : .black }

    var title: String {
        switch self {
        case .white: "White"
        case .random: "Random"
        case .black: "Black"
        }
    }

    /// "Random colour", "You play White"
    var sentence: String { side.map { "You play \($0.title)" } ?? "Random colour" }

    /// The side at the bottom of a preview: White for a random colour.
    var previewSide: Side { side ?? .white }

    var forNewGame: NewGame.Color {
        switch self {
        case .white: .white
        case .black: .black
        case .random: .random
        }
    }
}

/// How ratings read (`packages/game-core/src/rating/display.ts`): "1184", and "1184?" before the fifth rated game.
enum RatingText {
    static let provisionalGames = 5
    static func text(_ rating: Int, games: Int) -> String { text(rating, isProvisional: games < provisionalGames) }
    static func text(_ rating: Int, isProvisional: Bool) -> String { "\(rating)\(isProvisional ? "?" : "")" }
}

extension PlayHub.Ratings {
    subscript(_ pool: RatingPool) -> PlayHub.Rating {
        switch pool {
        case .bullet: bullet
        case .blitz: blitz
        case .rapid: rapid
        }
    }
}

/// What the app says to somebody without a membership. No price and no trial: the paywall asks the store for both
/// (ARCHITECTURE R11, R29).
enum MemberText {
    static func message(_ reason: PaywallReason, to what: String) -> String {
        switch reason {
        case .trialAvailable: "A membership lets you \(what)."
        case .trialUsed, .expired: "Your membership has ended. Renew it to \(what)."
        case .paymentFailed: "Your last payment didn’t go through. Update your payment method to \(what)."
        case .paused: "Your membership is paused. Resume it to \(what)."
        }
    }

    static func title(_ reason: PaywallReason) -> String {
        switch reason {
        case .trialAvailable: "Part of the Membership"
        case .trialUsed, .expired: "Membership Ended"
        case .paymentFailed: "Payment Problem"
        case .paused: "Membership Paused"
        }
    }

    static func button(_ reason: PaywallReason) -> String {
        switch reason {
        case .trialAvailable: "See Membership"
        case .trialUsed, .expired: "Renew Membership"
        case .paymentFailed: "Update Payment"
        case .paused: "Resume Membership"
        }
    }
}

extension Duration {
    var inSeconds: TimeInterval {
        let (seconds, attoseconds) = components
        return TimeInterval(seconds) + TimeInterval(attoseconds) / 1e18
    }
}
