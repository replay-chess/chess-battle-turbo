import RCChess
import RCData
import RCRealtime

/// The words of the search (docs/native/analysis/10 Appendix B.2). "Tab" is "device" here.
enum QueueCopy {
    static let cancel = "Cancel Search"
    static let backToPlay = "Back to Play"
    static let tryAgain = "Try Again"
    static let returnToGame = "Return to Game"
    static let searchHere = "Search Here Instead"
    static let playBot = "Play Against Bot"
    static let goToBoard = "Go to the Board"
    static let opponent = "Opponent"

    static let studyNote = "Study the position while you wait. You’ll get another 30 s once you’re matched."
    static let restarting = "Server update · rejoining in a few seconds"
    static let mergedNote = "Matched on your opponent’s time control"
    /// `PAIR_RATED_CAP` of packages/game-core.
    static let pairCapNote = "Casual: you’ve played 3 rated games with them today."
    static let readyStart = "White moves first. Clocks start once both sides have moved."

    static func line(_ tc: TimeControl, rated: Bool = true) -> String { "\(tc.poolLabel) · \(rated ? "rated" : "casual")" }

    static func range(_ range: QueueRange) -> String { "\(range.min)–\(range.max) · ±\(range.plusMinus)" }

    static func position(_ position: Challenge.Position?) -> String {
        guard let position else { return "Standard start" }
        let name = position.event ?? position.name
        return position.year.map { "\(name), \($0)" } ?? name
    }

    /// "Wijk aan Zee, 1999 · White to move after 23…Qd6"
    static func detail(_ position: Challenge.Position) -> String {
        let place = [position.event, position.year.map(String.init)].compactMap(\.self).joined(separator: ", ")
        let after = position.afterLabel.map { " " + $0.prefix(1).lowercased() + $0.dropFirst() } ?? ""
        return (place.isEmpty ? "" : "\(place) · ") + position.sideToMove.toMove + after
    }

    static func board(_ position: Challenge.Position?, isWaiting: Bool) -> String {
        var text = "Standard start position."
        if let position {
            let year = position.year.map { ", \($0)" } ?? ""
            let after = position.afterLabel.map { ", " + $0.prefix(1).lowercased() + $0.dropFirst() } ?? ""
            text = "\(position.name)\(year)\(after). \(position.sideToMove.toMove)."
        }
        return isWaiting ? "\(text) Waiting for an opponent." : text
    }

    static func colorWish(_ color: ColorChoice) -> String {
        color.side.map { "You play \($0.title)" } ?? "Colour picked at the match"
    }

    static func held(_ seconds: Int?) -> String {
        let start = "The only player waiting is the one you just played."
        return switch seconds {
        case nil: "\(start) You can be paired with them again soon, or with anyone new who joins."
        case .some(1...): "\(start) You can be paired with them again in about \(seconds!) s, or with anyone new who joins."
        default: "\(start) You can be paired with them again now."
        }
    }

    static func widened(_ widened: QueueModel.Widened, pool: RatingPool) -> String {
        "Still looking. We widened the range to ±\(widened.range.plusMinus) so you get a game sooner."
            + (widened.merged ? " Other \(pool.name) time controls can match you now." : "")
    }

    static func nobody(_ pool: RatingPool, _ tc: TimeControl, merged: Bool) -> String {
        "Nobody near your rating is queuing for \(pool.name)\(merged ? "" : " \(tc.rawValue)") right now. Play the same position against the bot, or try again."
    }

    struct Heading: Hashable {
        var overline: String
        var title: String
        var message: String?
    }

    /// `clock`: the time in the heading: how long the search runs, or how long it ran.
    static func heading(_ model: QueueModel, tc: TimeControl, clock: String, wait: String) -> Heading {
        let pool = model.joined?.ticket.pool ?? tc.pool
        switch model.state {
        case .initializing: return Heading(overline: "Connecting", title: "Joining the \(pool.name) pool…")
        case .searching, .widened:
            let studies = (model.joined?.ticket.studySeconds ?? 0) > 0
            return Heading(
                overline: "Searching · \(clock)", title: "Finding an Opponent",
                message: studies && model.state == .searching ? studyNote : nil)
        case .cancelling: return Heading(overline: "Cancelling…", title: "Leaving the Queue")
        case .offline:
            return Heading(
                overline: "Offline", title: "You’re Offline",
                message: "Matchmaking needs a connection. We’ll rejoin the queue when you’re back.")
        case .timeout:
            return Heading(
                overline: "Searched for \(clock)", title: "No Opponent Found",
                message: nobody(pool, tc, merged: model.widened?.merged ?? false))
        case .creating: return Heading(overline: "Creating game…", title: "Setting Up the Bot")
        case .matched:
            guard let match = model.match?.match else { return Heading(overline: "Match Found", title: "") }
            return Heading(
                overline: "Match Found",
                title: "vs \(match.opponent.displayName) \(RatingText.text(match.opponent.rating, isProvisional: match.opponent.provisional))",
                message: "You play \(match.you.title) · \(line(match.preset, rated: match.rated))")
        case .error: return failure(model.failure?.kind ?? .general, wait: wait)
        }
    }

    private static func failure(_ kind: QueueModel.Failure.Kind, wait: String) -> Heading {
        let (title, message) =
            switch kind {
            case .general, .paywall: ("Couldn’t Join Matchmaking", "The game server didn’t answer. No game was started.")
            case .inGame: ("You Have a Game in Progress", "Finish that game first. You can search again once it ends.")
            case .rateLimited:
                ("Couldn’t Join Matchmaking", "You aborted several games. You can queue again \(wait.isEmpty ? "now" : "in \(wait)").")
            case .moved: ("Searching on Another Device", "You started a search on another device. Only one device can search at a time.")
            case .stopped: ("Search Stopped", "The app was in the background for a while, so the search ended. No game was started.")
            case .botFailed:
                ("Couldn’t Start the Bot Game", "No game was started.\(wait.isEmpty ? "" : " Try again in \(wait).")")
            }
        return Heading(overline: "Error", title: title, message: message)
    }

    static func timeRow(_ model: QueueModel, tc: TimeControl) -> String {
        guard model.state == .widened, model.widened?.merged == true else { return line(tc) }
        return "\((model.joined?.ticket.pool ?? tc.pool).name) · \(tc.rawValue) or similar"
    }

    static func ready(studySeconds: Int) -> String {
        studySeconds > 0 ? "\(studySeconds) s to study. Clocks start once both sides have moved." : readyStart
    }

    static func countdown(studySeconds: Int) -> String { studySeconds > 0 ? "Study Phase Starts In" : "Game Starts In" }

    /// What VoiceOver says when the state changes.
    static func announcement(_ model: QueueModel, tc: TimeControl) -> String {
        let pool = model.joined?.ticket.pool ?? tc.pool
        switch model.state {
        case .searching, .widened:
            if let held = model.held { return self.held(held.seconds) }
            return model.widened.map { widened($0, pool: pool) } ?? "Finding an Opponent"
        case .matched:
            guard let match = model.match else { return "" }
            let seconds = (match.total + 999) / 1000
            let studies = (model.joined?.ticket.studySeconds ?? 0) > 0
            return "Match found. \(match.match.opponent.displayName). \(studies ? "Study phase" : "The game") starts in \(seconds) second\(seconds == 1 ? "" : "s")."
        default: return heading(model, tc: tc, clock: "", wait: "").title
        }
    }
}
