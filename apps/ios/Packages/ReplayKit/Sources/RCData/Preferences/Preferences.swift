import Foundation

/// `PreferencesV1` (`packages/contracts/src/http/preferences.ts`). Every leaf has the server's default, so a missing or
/// unknown value never fails.
public struct Preferences: Hashable, Sendable {
    public var board = BoardPreferences()
    public var pieces = PiecePreferences()
    public var sound = SoundPreferences()
    public var appearance = AppearancePreferences()
    public var notifications = NotificationPreferences()
    public var play = PlayPreferences()
    public var ai = AIPreferences()

    public init() {}
}

public struct BoardPreferences: Hashable, Sendable {
    public enum Theme: String, CaseIterable, Codable, Sendable { case graphite, walnut, sage, contrast }
    public enum Coordinates: String, CaseIterable, Codable, Sendable { case off, outside, inside }
    public enum Orientation: String, CaseIterable, Codable, Sendable { case auto, white }
    public enum Input: String, CaseIterable, Codable, Sendable { case click, drag, both }
    public enum Premove: String, CaseIterable, Codable, Sendable { case off, one, three }

    public var theme = Theme.graphite
    public var coords = Coordinates.inside
    public var lastMove = true
    public var legalMoves = true
    public var orientation = Orientation.auto
    public var input = Input.both
    public var premove = Premove.one
    public var autoQueen = false
    public var tapConfirm = false

    public init() {}
}

public struct PiecePreferences: Hashable, Sendable {
    public enum PieceSet: String, CaseIterable, Codable, Sendable { case replaychess }
    public enum Shadow: String, CaseIterable, Codable, Sendable { case classic, flat }
    public enum Size: String, CaseIterable, Codable, Sendable { case standard, large }
    public enum MoveAnimation: String, CaseIterable, Codable, Sendable { case off, fast, normal }

    public var set = PieceSet.replaychess
    public var shadow = Shadow.classic
    public var size = Size.standard
    public var animation = MoveAnimation.normal
    public var materialDiff = true

    public init() {}
}

public struct SoundPreferences: Hashable, Sendable {
    public enum VoiceRate: String, CaseIterable, Codable, Sendable {
        case normal = "1"
        case slow = "0.9"
        case fast = "1.2"
    }

    /// 0 to 100.
    public var volume = 60
    public var board = true
    public var lowTimeTick = true
    public var coachVoice = true
    public var voiceRate = VoiceRate.normal
    public var haptics = true

    public init() {}
}

/// May questions and games go to the AI coach's provider (ARCHITECTURE R16, R33)? The server refuses the coach with
/// 403 `ai_permission_required` until it is allowed.
///
///     prefs.update { $0.ai.permission = .allowed }
public struct AIPreferences: Hashable, Sendable {
    public enum Permission: String, CaseIterable, Codable, Sendable { case unset, allowed, declined }

    /// The version of the question this build asks. A higher one asks everybody again.
    public static let currentVersion = 1

    public var permission = Permission.unset {
        didSet { if permission != .unset { version = Self.currentVersion } }
    }
    /// The version of the question that was answered.
    public private(set) var version = 0
    public private(set) var at: Date?

    public init() {}

    public var isAllowed: Bool { permission == .allowed && version >= Self.currentVersion }
}

public struct AppearancePreferences: Hashable, Sendable {
    public enum Theme: String, CaseIterable, Codable, Sendable { case light, dark, system }
    /// `system` follows iOS. The system's Reduce Motion always wins, also over `full` (ARCHITECTURE R14).
    public enum Motion: String, CaseIterable, Codable, Sendable { case system, reduce, full }
    public enum Language: String, CaseIterable, Codable, Sendable { case en }

    public var theme = Theme.system
    public var dimBoardInDark = true
    public var motion = Motion.system
    public var language = Language.en
    public var singleKeyShortcuts = true

    public init() {}
}

public struct NotificationPreferences: Hashable, Sendable {
    public struct Channel: Hashable, Sendable {
        public var push: Bool
        public var email: Bool

        public init(push: Bool, email: Bool) {
            self.push = push
            self.email = email
        }
    }

    public enum ChannelKey: String, CaseIterable, Codable, Sendable {
        case challenge
        case tournamentStart = "tournament_start"
        case tournamentNew = "tournament_new"
        case reviewReady = "review_ready"
        case mistakesDue = "mistakes_due"
        case weeklyProgress = "weekly_progress"
        case productNews = "product_news"

        public var defaultChannel: Channel {
            switch self {
            case .challenge, .reviewReady, .mistakesDue: Channel(push: true, email: false)
            case .tournamentStart: Channel(push: true, email: true)
            case .tournamentNew, .productNews: Channel(push: false, email: false)
            case .weeklyProgress: Channel(push: false, email: true)
            }
        }
    }

    public var channels: [ChannelKey: Channel] = Dictionary(
        uniqueKeysWithValues: ChannelKey.allCases.map { ($0, $0.defaultChannel) })
    /// "HH:mm"
    public var reminderTime = "19:00"
    public var quietHoursEnabled = true

    public init() {}

    public subscript(_ key: ChannelKey) -> Channel {
        get { channels[key] ?? key.defaultChannel }
        set { channels[key] = newValue }
    }
}

/// The Play hub's remembered choices. Nil = the hub's own default.
public struct PlayPreferences: Hashable, Sendable {
    public var lastTab: PlayTab?
    public var tc: TimeControl?
    public var botStrength: BotStrength?
    public var friendStart: FriendStart?
    public var friendRated: Bool?
    public var onlinePosition: OnlinePosition?
    public var colorBot: ColorChoice?
    public var colorOnline: ColorChoice?

    public init() {}
}

/// Choices that belong to this device or have no place in the server's document.
public struct DevicePreferences: Hashable, Sendable {
    /// What the person allowed (docs/native/analysis/11 §13). Both are off until allowed. `replay` stays false in version
    /// 1: there is no screen recording (ARCHITECTURE R32).
    public struct Consent: Codable, Hashable, Sendable {
        public var analytics: Bool
        public var replay: Bool
        public var decidedAt: Date

        public init(analytics: Bool, replay: Bool, decidedAt: Date) {
            self.analytics = analytics
            self.replay = replay
            self.decidedAt = decidedAt
        }
    }

    /// Nil = not asked yet.
    public var consent: Consent?
    /// Not used any more: the answer is `Preferences.ai`, which the server checks.
    public var coachConsentAt: Date?
    /// Not used any more: the switch is `Preferences.sound.haptics`.
    public var haptics: Bool
    /// People (`user.ref`) who chose "Not Now" at the plan step on this device: they use the app without a membership
    /// (ARCHITECTURE R22). The server knows nothing about it.
    public var planDeclinedBy: Set<String>

    public init(consent: Consent? = nil, coachConsentAt: Date? = nil, haptics: Bool = true, planDeclinedBy: Set<String> = []) {
        self.consent = consent
        self.coachConsentAt = coachConsentAt
        self.haptics = haptics
        self.planDeclinedBy = planDeclinedBy
    }
}

// MARK: - Coding
//
// In this file because Swift only writes the encoders of types in their own file.

extension KeyedDecodingContainer {
    /// The value, or the default when it is missing, null, of another type or unknown.
    fileprivate func or<T: Decodable>(_ fallback: T, _ key: Key) -> T {
        (try? decodeIfPresent(T.self, forKey: key)) ?? fallback
    }

    fileprivate func opt<T: Decodable>(_ key: Key) -> T? {
        (try? decodeIfPresent(T.self, forKey: key)) ?? nil
    }
}

extension Preferences: Codable {
    enum CodingKeys: String, CodingKey { case v, board, pieces, sound, appearance, notifications, play, ai }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init()
        board = c.or(board, .board)
        pieces = c.or(pieces, .pieces)
        sound = c.or(sound, .sound)
        appearance = c.or(appearance, .appearance)
        notifications = c.or(notifications, .notifications)
        play = c.or(play, .play)
        ai = c.or(ai, .ai)
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(1, forKey: .v)
        try c.encode(board, forKey: .board)
        try c.encode(pieces, forKey: .pieces)
        try c.encode(sound, forKey: .sound)
        try c.encode(appearance, forKey: .appearance)
        try c.encode(notifications, forKey: .notifications)
        try c.encode(play, forKey: .play)
        try c.encode(ai, forKey: .ai)
    }
}

extension BoardPreferences: Codable {
    enum CodingKeys: String, CodingKey {
        case theme, coords, lastMove, legalMoves, orientation, input, premove, autoQueen, tapConfirm
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init()
        theme = c.or(theme, .theme)
        coords = c.or(coords, .coords)
        lastMove = c.or(lastMove, .lastMove)
        legalMoves = c.or(legalMoves, .legalMoves)
        orientation = c.or(orientation, .orientation)
        input = c.or(input, .input)
        premove = c.or(premove, .premove)
        autoQueen = c.or(autoQueen, .autoQueen)
        tapConfirm = c.or(tapConfirm, .tapConfirm)
    }
}

extension PiecePreferences: Codable {
    enum CodingKeys: String, CodingKey { case set, shadow, size, animation, materialDiff }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init()
        set = c.or(set, .set)
        shadow = c.or(shadow, .shadow)
        size = c.or(size, .size)
        animation = c.or(animation, .animation)
        materialDiff = c.or(materialDiff, .materialDiff)
    }
}

extension SoundPreferences: Codable {
    enum CodingKeys: String, CodingKey { case volume, board, lowTimeTick, coachVoice, voiceRate, haptics }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init()
        volume = min(max(c.or(volume, .volume), 0), 100)
        board = c.or(board, .board)
        lowTimeTick = c.or(lowTimeTick, .lowTimeTick)
        coachVoice = c.or(coachVoice, .coachVoice)
        voiceRate = c.or(voiceRate, .voiceRate)
        haptics = c.or(haptics, .haptics)
    }
}

extension AIPreferences: Codable {
    enum CodingKeys: String, CodingKey { case permission, version, at }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init()
        permission = c.or(permission, .permission)
        version = c.or(version, .version)
        at = c.opt(.at)
    }
}

extension AppearancePreferences: Codable {
    enum CodingKeys: String, CodingKey { case theme, dimBoardInDark, motion, language, singleKeyShortcuts }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init()
        theme = c.or(theme, .theme)
        dimBoardInDark = c.or(dimBoardInDark, .dimBoardInDark)
        motion = c.or(motion, .motion)
        language = c.or(language, .language)
        singleKeyShortcuts = c.or(singleKeyShortcuts, .singleKeyShortcuts)
    }
}

extension NotificationPreferences: Codable {
    enum CodingKeys: String, CodingKey { case channels, reminderTime, quietHours }
    private struct ChannelWire: Codable {
        var push: Bool?
        var email: Bool?
    }
    private struct QuietHoursWire: Codable {
        var enabled: Bool?
        var start: String?
        var end: String?
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init()
        let wire: [String: ChannelWire] = c.or([:], .channels)
        for key in ChannelKey.allCases {
            guard let w = wire[key.rawValue] else { continue }
            let base = key.defaultChannel
            channels[key] = Channel(push: w.push ?? base.push, email: w.email ?? base.email)
        }
        reminderTime = c.or(reminderTime, .reminderTime)
        let quiet: QuietHoursWire? = c.opt(.quietHours)
        quietHoursEnabled = quiet?.enabled ?? quietHoursEnabled
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        var wire: [String: ChannelWire] = [:]
        for key in ChannelKey.allCases { wire[key.rawValue] = ChannelWire(push: self[key].push, email: self[key].email) }
        try c.encode(wire, forKey: .channels)
        try c.encode(reminderTime, forKey: .reminderTime)
        // The hours are fixed by the contract.
        try c.encode(QuietHoursWire(enabled: quietHoursEnabled, start: "22:00", end: "08:00"), forKey: .quietHours)
    }
}

extension PlayPreferences: Codable {
    enum CodingKeys: String, CodingKey {
        case lastTab, tc, botStrength, friendStart, friendRated, onlinePosition, colorBot, colorOnline
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init()
        lastTab = c.opt(.lastTab)
        tc = c.opt(.tc)
        botStrength = c.opt(.botStrength)
        friendStart = c.opt(.friendStart)
        friendRated = c.opt(.friendRated)
        onlinePosition = c.opt(.onlinePosition)
        colorBot = c.opt(.colorBot)
        colorOnline = c.opt(.colorOnline)
    }
}

extension DevicePreferences: Codable {
    enum CodingKeys: String, CodingKey { case consent, coachConsentAt, haptics, planDeclinedBy }

    /// A file written by an older build has fewer keys.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            consent: c.opt(.consent), coachConsentAt: c.opt(.coachConsentAt), haptics: c.or(true, .haptics),
            planDeclinedBy: c.or([], .planDeclinedBy))
    }
}
