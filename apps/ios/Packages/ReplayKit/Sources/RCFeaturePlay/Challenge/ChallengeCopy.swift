import Foundation
import RCChess
import RCData

/// The words of a friend challenge (docs/native/analysis/10 Appendix B.3).
enum ChallengeCopy {
    static func clock(_ c: Challenge) -> String { "\(c.tc.group.poolName) \(c.tc.label)" }
    static func clockLong(_ c: Challenge) -> String {
        ClockSetting(initialSeconds: c.tc.initialSeconds, incrementSeconds: c.tc.incrementSeconds).longLabel
    }

    /// "Friend game · Blitz 5+3 · rated · from the start"
    static func overline(_ c: Challenge, to: String?) -> String {
        ["Friend game", clock(c), c.rated ? "rated" : "casual", c.position.map { "from \($0.name)" } ?? "from the start", to.map { "for @\($0)" }]
            .compactMap(\.self).joined(separator: " · ")
    }

    static func acceptOverline(_ c: Challenge) -> String { "Challenge · \(clock(c)) · \(c.rated ? "rated" : "casual")" }

    static func creatorSide(_ c: Challenge) -> Side? { c.creatorColor?.side }
    static func inviteeSide(_ c: Challenge) -> Side? { creatorSide(c)?.opposite }
    static func side(_ side: Side?) -> String { side?.title ?? "Random" }

    static func colourLine(_ c: Challenge) -> String {
        inviteeSide(c).map { "You play \($0.title)" } ?? "Random, decided when you accept"
    }

    static func acceptBody(_ c: Challenge) -> String {
        let colour = inviteeSide(c).map { "You play \($0.title)." } ?? "Your colour is decided when you accept."
        guard let position = c.position else { return "From the standard start. \(colour)" }
        let place = [position.event, position.year.map(String.init)].compactMap(\.self).joined(separator: " ")
        let from = place.isEmpty ? position.name : "\(position.name), \(place)"
        return "From \(from). \(colour)" + (c.studySeconds > 0 ? " \(c.studySeconds) s to study before the first move." : "")
    }

    static func challengesYou(_ c: Challenge) -> String { "\(c.creator.displayName) challenges you" }
    static func shareText(_ c: Challenge) -> String { "\(c.creator.displayName) challenges you to a \(c.tc.label) game on ReplayChess" }

    static func board(_ c: Challenge) -> String {
        guard let position = c.position else { return "Standard start position." }
        return "\(position.name). \(position.sideToMove.toMove)."
    }

    // The sender's screen.
    static let title = "Challenge a Friend"
    static let copiedLine = "Link copied. Send it in any chat."
    static let waitingNote = "The board opens for both of you when they join."
    static let expired = "Challenge links last 24 hours. Nobody used this one."
    static let cancelled = "The link no longer works. Your friend will see “This Game Doesn’t Exist”."
    static func createFailed(_ error: APIError) -> String {
        guard error.status == 429 else { return "Couldn’t create the challenge. Nothing was sent." }
        return error.isDailyLimit ? HubCopy.dailyCap : "Too many links at once. Wait a minute and try again."
    }
    static func sendTo(_ name: String) -> String { "Send this link to @\(name)" }
    static func declined(_ name: String) -> String { "\(name) declined. The link still works for someone else." }

    static func cancelFailed(_ error: APIError) -> String {
        if error.code == .timeout { return "Couldn’t cancel: the server didn’t answer in time. The link still works; try again." }
        if error.isConnectivity { return "Couldn’t cancel: you’re offline. The link still works; try again when you’re back online." }
        if error.status == 429 { return "Couldn’t cancel: too many tries. Wait a moment and try again." }
        if error.isTransient { return "Couldn’t cancel: the server had a problem. The link still works; try again." }
        return "Couldn’t cancel. The link still works; try again."
    }

    // The friend's screen.
    static let accept = "Accept Challenge"
    static let declinedToast = "Challenge declined."
    static let pairCap = "Casual: you’ve played 3 rated games with them today."
    static func creatorBusy(_ name: String) -> String { "\(name) is in another game right now. Try again when it ends." }
    static func dead(_ reason: JoinState.Reason) -> String {
        switch reason {
        case .unknown: "It may have been cancelled, or the link is mistyped."
        case .legacy: "This link is from an older version of ReplayChess. Ask your friend for a new one."
        case .expired: "Challenge links last 24 hours. Ask your friend for a new one."
        }
    }
    static func signIn(_ name: String) -> String { "Sign In to Accept \(name)’s Challenge" }
}

extension APIError {
    /// The 50 links of a day are used up, not only the ten of a minute.
    var isDailyLimit: Bool { details?["window"]?.stringValue == "day" || reason == "challenge_daily_limit" }
}

extension TimeClass {
    var poolName: String {
        switch self {
        case .bullet: "Bullet"
        case .blitz: "Blitz"
        case .rapid: "Rapid"
        case .classical: "Classical"
        case .daily: "Daily"
        case .untimed: "No clock"
        case .unknown: "Game"
        }
    }
}
