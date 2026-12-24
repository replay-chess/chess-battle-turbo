/// The clock of a game: time for the whole game and time added after each move. No clock at all is nil.
public struct ClockSetting: Codable, Hashable, Sendable {
    public var initialSeconds: Int
    public var incrementSeconds: Int

    public init(initialSeconds: Int, incrementSeconds: Int = 0) {
        self.initialSeconds = initialSeconds
        self.incrementSeconds = incrementSeconds
    }

    /// The nine choices of the app, in display order.
    public static let presets: [ClockSetting] = [
        (60, 0), (120, 1), (180, 0), (180, 2), (300, 0), (300, 3), (600, 0), (900, 10), (1800, 0),
    ].map { ClockSetting(initialSeconds: $0, incrementSeconds: $1) }

    /// "5+3"; "15s+0" when the time is not in whole minutes. The web's preset key.
    public var label: String {
        (initialSeconds % 60 == 0 ? "\(initialSeconds / 60)" : "\(initialSeconds)s") + "+\(incrementSeconds)"
    }

    /// "5 min + 3 s per move", "1 min per side".
    public var longLabel: String {
        let base = initialSeconds % 60 == 0 ? "\(initialSeconds / 60) min" : "\(initialSeconds) s"
        return incrementSeconds > 0 ? "\(base) + \(incrementSeconds) s per move" : "\(base) per side"
    }

    /// The preset with this label.
    public static func preset(_ label: String) -> ClockSetting? { presets.first { $0.label == label } }
    public var isPreset: Bool { Self.presets.contains(self) }

    public var speed: GameSpeed {
        switch initialSeconds + 40 * incrementSeconds {
        case ..<180: .bullet
        case ..<480: .blitz
        case ..<1500: .rapid
        default: .classical
        }
    }
}

/// The wire's time class. A stored "DAILY" game counts as classical here, as on the wire.
public enum GameSpeed: String, Codable, CaseIterable, Hashable, Sendable {
    case bullet, blitz, rapid, classical, untimed

    public static func of(_ clock: ClockSetting?) -> GameSpeed { clock?.speed ?? .untimed }

    /// The group that is shown and rated together: classical counts as rapid. Nil for untimed games.
    public var pool: RatingPool? {
        switch self {
        case .bullet: .bullet
        case .blitz: .blitz
        case .rapid, .classical: .rapid
        case .untimed: nil
        }
    }
}

/// Raw values are the wire's; `name` is for people.
public enum RatingPool: String, Codable, CaseIterable, Hashable, Sendable {
    case bullet, blitz, rapid

    public var name: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }
}

extension ClockSetting? {
    /// "Blitz 5+3", "Untimed".
    public var timeLabel: String {
        guard let self else { return "Untimed" }
        return "\(self.speed.pool?.name ?? "") \(self.label)"
    }
}
