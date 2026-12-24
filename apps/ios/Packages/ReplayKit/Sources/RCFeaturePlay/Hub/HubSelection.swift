import Foundation
import RCChess
import RCData

/// The choices of the Play hub that win over the remembered ones: from the link, then every option the person changes here
/// (port of `apps/web/features/play/hub/hub-state.ts`).
struct HubChoices: Hashable {
    var tab: PlayTab?
    var position: String?
    var tc: TimeControl?
    /// Per tab: the colour of a link belongs to the tab the link opens.
    var colors: [PlayTab: ColorChoice] = [:]
    var strength: BotStrength?
    var friendStart: FriendStart?
    var friendRated: Bool?
    var onlinePosition: OnlinePosition?
    /// A username, lower case.
    var opponent: String?

    init() {}

    init(_ link: PlayHubLink, prefs: PlayPreferences) {
        tab = link.tab ?? (link.opponent != nil ? .friend : link.opening != nil ? .bot : nil)
        position = link.position
        tc = link.timeControl
        strength = link.strength
        friendStart = link.friendStart
        friendRated = link.friendRated
        onlinePosition = link.onlinePosition
        opponent = link.opponent
        if let color = link.color { colors[tab ?? prefs.lastTab ?? HubSelection.defaultTab] = color }
    }
}

/// What the server knows and the selection depends on.
struct HubContext: Hashable {
    var positions: [PlayHub.Position] = []
    var hasPositionOfTheDay = false
    /// Nil when the person has no Blitz rating yet.
    var blitzRating: Int?
    /// Somebody without a membership starts with what they can play.
    var isMember = true
}

/// What the hub shows and what its button does: the choices, then the preferences, then the defaults.
struct HubSelection: Hashable {
    static let defaultTab = PlayTab.online
    static let defaultTimeControl = TimeControl.m5i3
    static let defaultStrength = BotStrength.s1200

    var tab: PlayTab
    /// The chosen legend position; nil when there is none.
    var position: PlayHub.Position?
    var tc: TimeControl
    /// Of the current tab.
    var color: ColorChoice
    var strength: BotStrength
    var friendStart: FriendStart
    var friendRated: Bool
    var onlinePosition: OnlinePosition
    var opponent: String?

    init(_ choices: HubChoices, prefs: PlayPreferences, context: HubContext) {
        tab = choices.tab ?? (context.isMember ? prefs.lastTab ?? Self.defaultTab : .bot)
        position = context.positions.first { $0.slug == choices.position } ?? context.positions.first
        tc = choices.tc ?? prefs.tc ?? Self.defaultTimeControl
        strength = choices.strength ?? prefs.botStrength ?? context.blitzRating.map(BotStrength.nearest) ?? Self.defaultStrength
        friendStart = (choices.friendStart ?? prefs.friendStart) == .legend && position != nil ? .legend : .start
        friendRated = choices.friendRated ?? prefs.friendRated ?? true
        onlinePosition = context.hasPositionOfTheDay ? choices.onlinePosition ?? prefs.onlinePosition ?? .legend : .start
        opponent = choices.opponent
        color = choices.colors[tab] ?? Self.defaultColor(tab, prefs: prefs, position: position)
    }

    /// Legend: the hero's side. Bot and Friend: White. Online: random.
    static func defaultColor(_ tab: PlayTab, prefs: PlayPreferences, position: PlayHub.Position?) -> ColorChoice {
        switch tab {
        case .legend: position.map { ColorChoice($0.heroSide) } ?? .white
        case .bot: prefs.colorBot ?? .white
        case .friend: .white
        case .online: prefs.colorOnline ?? .random
        }
    }

    /// A friend game from a legend position is rated only when the position is balanced.
    func canBeRated(_ ratedSlugs: [String]) -> Bool {
        friendStart == .start || position.map { ratedSlugs.contains($0.slug) } ?? false
    }

    /// The clock on the screen: a practice position is played at its own.
    func shownTimeControl(practice: Bool) -> TimeControl {
        tab == .legend && practice ? position?.tc ?? tc : tc
    }

    // MARK: What the button sends

    func newChallenge(ratedSlugs: [String]) -> NewChallenge {
        let start: NewChallenge.Start = if friendStart == .legend, let position { .legend(slug: position.slug) } else { .start }
        return NewChallenge(start: start, tc: tc, color: color, rated: friendRated && canBeRated(ratedSlugs))
    }

    /// `opening`: "Play This Opening" starts the bot game from there.
    func newBotGame(openingRef: String?) -> NewGame {
        NewGame(
            start: openingRef.map { .opening(ref: $0) } ?? .initial, color: color.forNewGame, botElo: strength.rawValue, tc: ClockSeconds(tc))
    }

    /// A legend position while legend practice is switched off.
    var newPositionGame: NewGame? {
        position.map { NewGame(start: .position(ref: $0.slug), color: color.forNewGame, tc: ClockSeconds(tc)) }
    }

    var queueLink: QueueLink { QueueLink(timeControl: tc, position: onlinePosition, color: color) }
}

extension BotStrength {
    /// The step of the slider that is nearest to a rating; a tie goes to the weaker one.
    static func nearest(_ rating: Int) -> BotStrength {
        allCases.reduce(.s400) { abs($1.rawValue - rating) < abs($0.rawValue - rating) ? $1 : $0 }
    }
}

/// The search field of the Legend tab: every word must begin some word of the players, the event, the year or the themes.
/// Case and accents do not matter; one letter finds everything.
enum LegendSearch {
    static func filter(_ positions: [PlayHub.Position], _ query: String) -> [PlayHub.Position] {
        let wanted = words(query)
        guard isSearch(query), !wanted.isEmpty else { return positions }
        return positions.filter { position in
            let found = words(
                [position.name, position.white, position.black, position.event ?? "", position.year.map(String.init) ?? ""]
                    .joined(separator: " ") + " " + position.themes.joined(separator: " "))
            return wanted.allSatisfy { word in found.contains { $0.hasPrefix(word) } }
        }
    }

    static func isSearch(_ query: String) -> Bool { query.trimmingCharacters(in: .whitespaces).count >= 2 }

    private static func words(_ text: String) -> [String] {
        text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "en_US")).lowercased()
            .components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }
    }
}
