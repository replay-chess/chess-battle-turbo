import RCChess
import RCData

/// The words of the Play hub (docs/native/analysis/10 Appendix B.1).
enum HubCopy {
    static func tab(_ tab: PlayTab) -> String {
        switch tab {
        case .legend: "Legend"
        case .bot: "Bot"
        case .friend: "Friend"
        case .online: "Online"
        }
    }

    static func button(_ tab: PlayTab) -> String {
        switch tab {
        case .legend: "Play This Position"
        case .bot: "Play the Bot"
        case .friend: "Create Challenge Link"
        case .online: "Find Opponent"
        }
    }

    static let creating = "Creating game…"
    static let creatingLink = "Creating link…"

    static func note(_ tab: PlayTab, practice: Bool, pool: RatingPool, color: ColorChoice) -> String {
        switch tab {
        case .legend: practice ? practiceNote : "vs Engine at your level · you can also queue online from the Online tab."
        case .bot: "Unlimited bot games. Unrated, but the coach still reviews them."
        case .friend: "Your friend picks up the link; no account needed to view."
        case .online:
            "Rated · \(pool.name) pool · you play \(color.side.map { $0.title.lowercased() } ?? "a random colour")"
        }
    }

    static let practiceNote = "Legend practice: study the position, then play it at its own clock."
    static let pickPosition = "Pick a position from the list to play it."
    static let offline = "Needs a connection"
    static let liveGameFirst = "Finish your current game first."
    static let onlinePaused = "Online games are paused for maintenance."
    /// One clear line for somebody without a membership.
    static let deviceGame = "This game stays on this device. It isn’t saved to your account and gets no review."
    static let deviceGameOpen = "You have an unfinished bot game on this device."
    static let continueGame = "Continue"

    static func liveEngine(_ opponent: String?) -> String {
        "You’re still in a \(opponent.map { "game against \($0)" } ?? "live game"): its clock keeps running."
    }

    static func liveGame(_ opponent: String?) -> String {
        "You have a game in progress\(opponent.map { " vs \($0)" } ?? "")."
    }

    static func createError(_ error: APIError) -> String {
        if error.code == .timeout { return "Failed to create game. The server didn’t answer in time. Try again." }
        if error.isConnectivity { return "Failed to create game. Check your connection and try again." }
        if let status = error.status, status >= 500 { return "Failed to create game. The server had a problem. Try again." }
        return "Failed to create game. Try again."
    }

    static let gone = "That position is no longer available."
    static let dailyCap = "You’ve created a lot of links today. Try again tomorrow."
    static func rateLimited(_ seconds: Int) -> String { "Too many new games. Try again in \(ClockText.countdown(seconds * 1000))." }

    static func membership(_ tab: PlayTab) -> String {
        switch tab {
        case .legend: "play the positions of the legends, with the coach’s review after each game"
        case .bot: "play"
        case .friend: "play your friends with a link"
        case .online: "play people near your rating"
        }
    }

    static let searchPrompt = "Search legends…"
    static let searchHint = "Try a player, an event or a year."
    static let clearSearch = "Clear Search"
    static func searchEmpty(_ query: String) -> String { "No legends match “\(query.trimmingCharacters(in: .whitespaces))”" }
    static let noPositionsTitle = "No Legend Positions Yet"
    static let noPositions = "Legend positions appear here once they are published."

    static let friendHint = "You get a link and a QR code. The game starts when your friend opens it."
    static let friendCasual = "Casual: shared and legend positions are never rated"
    static func opponentHint(_ name: String) -> String { "Send this link to @\(name). Anyone with the link can accept." }

    static let onlineLegendHint = "Both players get the same famous position and a 30 s look before the first move."
    static let onlineStartOnly = "Everyone starts from the standard position for now."

    static func strength(_ step: BotStrength) -> String {
        switch step {
        case .s400: "Learning the moves. Leaves pieces hanging."
        case .s800: "Knows the basics, misses two-move tactics."
        case .s1200: "Knows tactics, slips under pressure."
        case .s1600: "Solid club player. Punishes loose pieces."
        case .s2000: "Strong. Plays near engine level in sharp positions."
        }
    }

    static func strengthCaption(_ step: BotStrength, rating: Int?) -> String {
        let isClose = rating.map { abs(step.rawValue - $0) <= 200 } ?? false
        return strength(step) + (isClose ? " Close to your rating." : "")
    }

    /// The bot's name, as on the web.
    static func bot(_ step: BotStrength) -> (name: String, quote: String) {
        switch step {
        case .s400: ("New bot", "“I’m still learning how the knight moves.”")
        case .s800: ("Casual bot", "“I like simple plans. Watch your loose pieces.”")
        case .s1200: ("Club bot", "“I know my tactics. I get nervous when you attack.”")
        case .s1600: ("Strong club bot", "“Leave a piece hanging and I’ll take it.”")
        case .s2000: ("Expert bot", "“Bring your best preparation.”")
        }
    }

    struct Opponent: Hashable {
        /// One letter or "?".
        var initials: String
        var name: String
        var note: String
    }

    /// `legendOpponent`: whose side the engine takes; nil when the colour is random.
    static func opponent(_ s: HubSelection, legendOpponent: String?, rating: Int?) -> Opponent {
        switch s.tab {
        case .legend:
            return Opponent(initials: "E", name: "Engine", note: legendOpponent.map { "plays \($0)’s side" } ?? "plays the other side")
        case .bot:
            let bot = bot(s.strength)
            return Opponent(initials: "B", name: bot.name, note: bot.quote)
        case .friend:
            return Opponent(initials: "?", name: s.opponent.map { "@\($0)" } ?? "Your friend", note: "joins from your link")
        case .online:
            let rating = rating ?? 1500
            return Opponent(initials: "?", name: "Opponent", note: "about your rating · \(rating - 100)–\(rating + 100)")
        }
    }
}

/// The board of the hub: the position the game will start from.
struct HubPreview: Hashable {
    var fen: String
    var name: String
    var note: String
    /// For VoiceOver.
    var label: String

    static let start = HubPreview(
        fen: FEN.initial, name: "Standard start position", note: Side.white.toMove, label: "Start position. Preview.")

    init(fen: String, name: String, note: String, label: String) {
        self.fen = fen
        self.name = name
        self.note = note
        self.label = label
    }

    init(_ selection: HubSelection, hub: PlayHub?, opening: OpeningPage?) {
        let legend = selection.position.map {
            HubPreview(fen: $0.fen, name: $0.name, note: $0.sub, label: "\($0.name), \($0.sub). Preview.")
        }
        switch selection.tab {
        case .legend: self = legend ?? .start
        case .bot:
            self = opening.map {
                HubPreview(
                    fen: $0.fen, name: $0.name, note: "\($0.line) · \(FEN.sideToMove($0.fen).toMove)",
                    label: "\($0.name). Preview.")
            } ?? .start
        case .friend: self = selection.friendStart == .legend ? legend ?? .start : .start
        case .online:
            self = selection.onlinePosition == .legend
                ? hub?.pod.map { HubPreview(fen: $0.fen, name: $0.name, note: $0.sub, label: "\($0.name), \($0.sub). Preview.") } ?? .start
                : .start
        }
    }
}
