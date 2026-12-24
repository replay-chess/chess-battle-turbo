import Foundation

// Search, reports, contact, help, legal texts, consent and the server's own notices.

// MARK: - Search

/// `GET /api/search` and `GET /api/me/search`.
public struct SearchHit: Codable, Hashable, Sendable, Identifiable {
    public enum Kind: String, UnknownDecodable, CaseIterable {
        case page, help, legend, position, opening, game, unknown
        public static let allCases: [Kind] = [.page, .help, .legend, .position, .opening, .game]
    }

    public var type: Kind
    public var ref: String
    public var title: String
    public var subtitle: String
    /// A web path; open it with the link router.
    public var href: String
    /// Positions and openings.
    public var fen: String?

    public var id: String { type.rawValue + ":" + ref }
}

public struct SearchResults: Codable, Hashable, Sendable {
    @Lossy public var results: [SearchHit]
}

extension APIRequest where Value == SearchResults {
    /// `limit` counts per kind. Only a signed-in person can search their games.
    public static func search(_ text: String, types: [SearchHit.Kind] = [], limit: Int = 4, signedIn: Bool) -> Self {
        let kinds = types.filter { $0 != .unknown && (signedIn || $0 != .game) }.map(\.rawValue).joined(separator: ",")
        return Self(
            .get, signedIn ? "/api/me/search" : "/api/search",
            query: [("q", text)].with("types", kinds.isEmpty ? nil : kinds).with("limit", limit),
            access: signedIn ? .user : .open, cache: signedIn ? .none : .maxAge(.seconds(300)))
    }
}

// MARK: - Reports

/// The body of `POST /api/reports` (ARCHITECTURE R35): what is wrong with something, and why.
public enum Report: Hashable, Sendable, Encodable {
    public enum ContentReason: String, Codable, Hashable, Sendable, CaseIterable {
        case other
        case wrongSolution = "wrong_solution"
        case betterMove = "better_move"
        case illegalMove = "illegal_move"
        case textWrong = "text_wrong"
    }

    public enum PlayerReason: String, Codable, Hashable, Sendable, CaseIterable {
        case cheating, abuse, other
        case inappropriateName = "inappropriate_name"
    }

    public enum GameReason: String, Codable, Hashable, Sendable, CaseIterable { case cheating, abuse, other }

    public enum CoachReason: String, Codable, Hashable, Sendable, CaseIterable { case offensive, wrong, other }

    public enum PositionReason: String, Codable, Hashable, Sendable, CaseIterable {
        case abuse, other
        case inappropriateName = "inappropriate_name"
    }

    /// A Mistake Bank card, by its `cardRef`. Members only.
    case mistake(ref: String, fen: String, ContentReason, note: String? = nil)
    case puzzle(id: String, fen: String, ContentReason, note: String? = nil)
    /// `ref` is `PlayerProfile.player.ref`.
    case player(ref: String, PlayerReason, note: String? = nil)
    case game(ref: String, playerRef: String, GameReason, note: String? = nil)
    /// An answer of the AI coach, by its message ref.
    case coachAnswer(ref: String, CoachReason, note: String? = nil)
    /// A shared position, by its code.
    case sharedPosition(code: String, PositionReason, note: String? = nil)

    private enum Keys: String, CodingKey { case targetType, targetRef, reportedUserRef, reason, note, fen }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        func put(_ type: String, _ ref: String, _ reason: some RawRepresentable<String>, _ note: String?) throws {
            try c.encode(type, forKey: .targetType)
            try c.encode(ref, forKey: .targetRef)
            try c.encode(reason.rawValue, forKey: .reason)
            let text = note?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let text, !text.isEmpty { try c.encode(text, forKey: .note) }
        }
        switch self {
        case .mistake(let ref, let fen, let reason, let note):
            try put("mistake", ref, reason, note)
            try c.encode(fen, forKey: .fen)
        case .puzzle(let id, let fen, let reason, let note):
            try put("puzzle", id, reason, note)
            try c.encode(fen, forKey: .fen)
        case .player(let ref, let reason, let note): try put("user", ref, reason, note)
        case .game(let ref, let playerRef, let reason, let note):
            try put("game", ref, reason, note)
            try c.encode(playerRef, forKey: .reportedUserRef)
        case .coachAnswer(let ref, let reason, let note): try put("coach_answer", ref, reason, note)
        case .sharedPosition(let code, let reason, let note): try put("shared_position", code, reason, note)
        }
    }
}

public struct ReportSent: Codable, Hashable, Sendable {
    public var ref: String
    /// The person reported the same thing before.
    public var duplicate: Bool
}

extension APIRequest where Value == ReportSent {
    public static func report(_ report: Report, key: String = .idempotencyKey()) -> Self {
        Self(.post, "/api/reports", body: report, idempotencyKey: key, cache: .none)
    }
}

// MARK: - Contact and feedback

public enum ContactTopic: String, Codable, Hashable, Sendable, CaseIterable {
    case billing, importing, coach, bug, other
}

/// The body of `POST /api/contact`. Signed-in people only; a signed-out person writes a mail.
public struct ContactMessage: Codable, Hashable, Sendable {
    public struct Context: Codable, Hashable, Sendable {
        public var path: String?
        public var ref: String?
        public init(path: String? = nil, ref: String? = nil) {
            self.path = path
            self.ref = ref
        }
    }

    public var name: String
    public var email: String
    public var topic: ContactTopic
    public var message: String
    public var context: Context?

    public init(name: String, email: String, topic: ContactTopic, message: String, context: Context? = nil) {
        self.name = name
        self.email = email
        self.topic = topic
        self.message = message
        self.context = context
    }
}

public struct ContactSent: Codable, Hashable, Sendable {
    /// "RC-20418"
    public var reference: String
}

extension APIRequest where Value == ContactSent {
    public static func contact(_ message: ContactMessage, key: String = .idempotencyKey()) -> Self {
        Self(.post, "/api/contact", body: message, access: .optional, idempotencyKey: key, cache: .none)
    }
}

extension APIRequest where Value == NoContent {
    /// A word about an error the person saw. `eventID` is Sentry's.
    public static func feedback(_ message: String, path: String, eventID: String? = nil) -> Self {
        Self(.post, "/api/feedback", body: FeedbackBody(eventId: eventID, message: message, path: path), access: .optional, cache: .none)
    }
}

// MARK: - Help and legal texts

/// `GET /api/help`
public struct HelpContent: Codable, Hashable, Sendable {
    public struct Topic: Codable, Hashable, Sendable, Identifiable {
        public var id: String
        public var name: String
        public var description: String
    }

    public struct Link: Codable, Hashable, Sendable {
        public var label: String
        public var href: String
    }

    public struct Answer: Codable, Hashable, Sendable, Identifiable {
        public var id: String
        /// A `Topic.id`.
        public var topic: String
        public var q: String
        public var a: String
        public var links: [Link]
    }

    public struct Popular: Codable, Hashable, Sendable, Identifiable {
        public var id: String
        public var label: String
        public var title: String
        public var body: String
        public var href: String
        public var signedInHref: String?
    }

    public var platform: String
    @Lossy public var topics: [Topic]
    @Lossy public var answers: [Answer]
    @Lossy public var popular: [Popular]
}

/// `GET /api/content/legal/{id}`
public struct LegalDocument: Codable, Hashable, Sendable {
    public struct Run: Codable, Hashable, Sendable {
        public var text: String
        /// A web address or a path of ours.
        public var href: String?
    }

    /// A paragraph, a list or a table. A kind this build does not know is left out by `Section`.
    public enum Block: Hashable, Sendable {
        case paragraph([Run])
        case list([[Run]])
        case table(caption: String, head: [String], rows: [[[Run]]])
    }

    public struct Section: Codable, Hashable, Sendable, Identifiable {
        public var id: String
        public var title: String
        @Lossy public var blocks: [Block]
    }

    public var id: String
    public var audience: String
    public var title: String
    public var description: String
    /// "2026-12-01"
    public var updated: String?
    public var effective: String?
    public var sections: [Section]
}

extension LegalDocument.Block: Codable {
    private enum Keys: String, CodingKey { case kind, runs, items, caption, head, rows }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "paragraph": self = .paragraph(try c.decode([LegalDocument.Run].self, forKey: .runs))
        case "list": self = .list(try c.decode([[LegalDocument.Run]].self, forKey: .items))
        case "table":
            self = .table(
                caption: try c.decode(String.self, forKey: .caption), head: try c.decode([String].self, forKey: .head),
                rows: try c.decode([[[LegalDocument.Run]]].self, forKey: .rows))
        default: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown block")
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch self {
        case .paragraph(let runs):
            try c.encode("paragraph", forKey: .kind)
            try c.encode(runs, forKey: .runs)
        case .list(let items):
            try c.encode("list", forKey: .kind)
            try c.encode(items, forKey: .items)
        case .table(let caption, let head, let rows):
            try c.encode("table", forKey: .kind)
            try c.encode(caption, forKey: .caption)
            try c.encode(head, forKey: .head)
            try c.encode(rows, forKey: .rows)
        }
    }
}

public enum LegalText: String, Hashable, Sendable, CaseIterable {
    case terms, privacy, cookies, licenses
    case deleteAccount = "delete-account"

    public init(_ page: LegalPage) {
        switch page {
        case .privacy: self = .privacy
        case .terms: self = .terms
        case .cookies: self = .cookies
        case .licenses: self = .licenses
        }
    }
}

extension APIRequest where Value == HelpContent {
    public static func help() -> Self {
        Self(.get, "/api/help", query: [("platform", "ios")], access: .open, cache: .maxAge(.seconds(3600)), keepsCopy: true)
    }
}

extension APIRequest where Value == LegalDocument {
    public static func legal(_ text: LegalText) -> Self {
        Self(
            .get, "/api/content/legal/\(text.rawValue)", query: [("audience", "app"), ("platform", "ios")], access: .open,
            cache: .maxAge(.seconds(3600)), keepsCopy: true)
    }
}

// MARK: - Consent

public struct StoredConsent: Codable, Hashable, Sendable {
    public var v: Int
    public var analytics: Bool
    public var replay: Bool
    public var marketing: Bool
    public var at: Date
    public var source: String
}

public struct ConsentAnswer: Codable, Hashable, Sendable {
    /// Nil = the account has no choice stored, or nobody is signed in.
    public var consent: StoredConsent?
}

/// The body of `PUT /api/consent`.
public struct ConsentUpdate: Codable, Hashable, Sendable {
    public enum Method: String, Codable, Hashable, Sendable { case reject, save }

    public private(set) var v = 1
    public var analytics: Bool
    /// Always false: this app has no screen recording (ARCHITECTURE R32).
    public private(set) var replay = false
    /// Always false: there is no advertising.
    public private(set) var marketing = false
    public private(set) var method: Method
    public private(set) var source = "app"
    /// 16 characters, one per installation.
    public var anonId: String?

    public init(analytics: Bool, anonId: String?) {
        self.analytics = analytics
        method = analytics ? .save : .reject
        self.anonId = anonId
    }
}

extension APIRequest where Value == ConsentAnswer {
    public static func consent() -> Self { Self(.get, "/api/consent", access: .optional, cache: .none) }
    public static func setConsent(_ update: ConsentUpdate) -> Self {
        Self(.put, "/api/consent", body: update, access: .optional, cache: .none)
    }
}

// MARK: - The server about itself

/// `GET /api/system/notice`
public struct SystemStatusAnswer: Codable, Hashable, Sendable {
    public struct Client: Codable, Hashable, Sendable {
        /// Older versions are refused with 426.
        public var min: String?
        public var latest: String?
        public var storeUrl: String?
    }

    public struct Clients: Codable, Hashable, Sendable {
        public var ios: Client
        public var android: Client
    }

    public var notice: SystemNotice?
    public var clients: Clients?
}

extension APIRequest where Value == SystemStatusAnswer {
    public static func systemNotice() -> Self { Self(.get, "/api/system/notice", access: .open, cache: .none) }
}

/// `GET /api/return-target`: what a link behind the sign-in screen leads to.
public struct ReturnTarget: Codable, Hashable, Sendable {
    public enum Kind: String, UnknownDecodable {
        case legend, opening, challenge, page, unknown
        case legendPosition = "legend_position"
    }
    public enum Verb: String, UnknownDecodable { case play, open, review, join, unknown }
    public enum Orientation: String, UnknownDecodable { case white, black, unknown }

    public var kind: Kind
    public var label: String
    public var detail: String?
    public var verb: Verb
    public var fen: String?
    public var orientation: Orientation?
}

extension APIRequest where Value == ReturnTarget {
    /// `path` is a path of our site, "/t/friday-arena".
    public static func returnTarget(_ path: String) -> Self {
        Self(.get, "/api/return-target", query: [("path", path)], access: .open, cache: .maxAge(.seconds(300)))
    }
}

// MARK: - Bodies

private struct FeedbackBody: Encodable {
    var eventId: String?
    var message: String
    var path: String
}
