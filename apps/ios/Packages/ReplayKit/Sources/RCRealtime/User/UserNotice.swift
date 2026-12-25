import Foundation
import RCChess
import RCData

/// A short message about something that happened elsewhere: a toast.
public struct UserNotice: Identifiable, Hashable, Sendable {
    public enum Kind: Hashable, Sendable { case info, success, achievement }

    public struct Action: Hashable, Sendable {
        public var title: String
        public var route: AppRoute
        public init(title: String, route: AppRoute) {
            self.title = title
            self.route = route
        }
    }

    /// The same thing has the same id, on every device and every time it is told.
    public var id: String
    public var kind = Kind.info
    public var text: String
    public var action: Action?
    /// How long it stays. Nil: as long as others of its kind.
    public var seconds: Double?

    public init(id: String, kind: Kind = .info, text: String, action: Action? = nil, seconds: Double? = nil) {
        self.id = id
        self.kind = kind
        self.text = text
        self.action = action
        self.seconds = seconds
    }
}

extension UserNotice {
    static let events: Set<String> = [
        "challenge:accepted", "challenge:declined", "challenge:invited", "queue:matched", "tournament:paired",
        "tournament:starting_soon", "tournament:cancelled", "milestone:awarded", "export:ready",
    ]

    /// What the app says about `event` (docs/native/analysis/03 §19.2). Nil when the open screen tells it, or when the event
    /// cannot be used.
    @MainActor
    init?(_ event: RealtimeEvent, screens: OpenScreens) {
        let p = event.payload
        switch event.name {
        case "challenge:accepted":
            guard let answer = ChallengeAnswer(event), let ref = answer.gameRef, !screens.shows(.challenge, answer.code) else { return nil }
            self.init(
                id: "chl:\(answer.code)", kind: .success, text: "\(answer.name) accepted your challenge",
                action: .init(title: "Go to the Board", route: .game(ref: ref)))
        case "challenge:declined":
            guard let answer = ChallengeAnswer(event), !screens.shows(.challenge, answer.code) else { return nil }
            self.init(id: "chl:\(answer.code):declined", text: "\(answer.name) declined. The link still works for someone else.")
        case "challenge:invited":
            guard let code = p["code"]?.text else { return nil }
            let name = p["from"]?["displayName"]?.text ?? "Your opponent"
            let clock = p["tc"]?.text.map { " (\($0))" } ?? ""
            self.init(
                id: "chl:\(code):invited", text: "\(name) challenges you to a new game\(clock)",
                action: .init(title: "Accept", route: .join(code: code)), seconds: 60)
        case "queue:matched":
            guard let ref = p["gameRef"]?.text, !screens.isSearching, !screens.shows(.game, ref) else { return nil }
            self.init(id: "match:\(ref)", text: "Match found", action: .init(title: "Open Game", route: .game(ref: ref)))
        case "tournament:paired":
            guard let ref = p["gameRef"]?.text, let slug = p["slug"]?.text, !screens.shows(.arena, slug), !screens.shows(.game, ref)
            else { return nil }
            self.init(
                id: "tn-toast-paired-\(ref)", text: "Your tournament game is ready",
                action: .init(title: "Go to Game", route: .game(ref: ref)))
        case "tournament:starting_soon":
            guard let slug = p["slug"]?.text, let name = p["name"]?.text else { return nil }
            self.init(
                id: "tn-soon:\(slug):\(p["startsAt"]?.intValue ?? 0)", text: "\(name.prefix(100)) starts in 5 minutes",
                action: .init(title: "Open Lobby", route: .tournament(slug: slug)))
        case "tournament:cancelled":
            guard let slug = p["slug"]?.text, !screens.shows(.arena, slug) else { return nil }
            let why = p["reason"]?.stringValue == "not_enough_players" ? ": not enough players joined." : "."
            self.init(id: "tn-toast-cancelled-\(slug)", text: "This tournament was cancelled\(why)")
        case "milestone:awarded":
            guard let kind = p["kind"]?.text, let key = p["key"]?.text, let title = p["title"]?.text else { return nil }
            self.init(id: "milestone:\(kind):\(key)", kind: .achievement, text: String(title.prefix(80)))
        case "export:ready":
            guard let job = p["jobRef"]?.text else { return nil }
            self.init(
                id: "export:\(job)", kind: .success, text: "Your data export is ready",
                action: .init(title: "Open", route: .settings(.account)))
        default: return nil
        }
    }
}
