import Foundation
import RCData

/// The second line of each row in the list: what is set now (`apps/web/features/settings/summaries.ts`).
enum SettingsSummary {
    static func board(_ board: BoardPreferences) -> String { "\(board.theme.title) · coordinates \(board.coords.rawValue)" }

    static func pieces(_ pieces: PiecePreferences) -> String { "ReplayChess · \(pieces.shadow == .flat ? "flat" : "classic")" }

    static func sounds(_ sound: SoundPreferences) -> String { sound.volume <= 0 ? "Muted" : "Volume \(sound.volume)%" }

    static func appearance(_ appearance: AppearancePreferences) -> String { appearance.theme.title }

    static func training(_ prefs: TrainPrefs) -> String {
        "\(prefs.bankDailyCap) a day · \(prefs.newPerDay) new · \(hour(prefs.releaseHour))"
    }

    static func notifications(_ prefs: NotificationPreferences) -> String {
        // "New tournaments" is not offered yet, so it does not count.
        let shown = NotificationPreferences.ChannelKey.allCases.filter { $0 != .tournamentNew }.map { prefs[$0] }
        return switch (shown.contains(where: \.push), shown.contains(where: \.email)) {
        case (true, true): "Push and email"
        case (true, false): "Push only"
        case (false, true): "Email only"
        case (false, false): "Off"
        }
    }

    static func connected(_ accounts: [MeAccount]?) -> String {
        guard let accounts else { return "Chess.com and Lichess" }
        return switch (accounts.contains { $0.provider == .chesscom }, accounts.contains { $0.provider == .lichess }) {
        case (true, true): "Both linked"
        case (true, false): "Chess.com linked"
        case (false, true): "Lichess linked"
        case (false, false): "Nothing linked"
        }
    }

    static func membership(_ entitlement: Entitlement?) -> String {
        guard let entitlement else { return "No membership" }
        switch entitlement.state {
        case .paused: return "Coaching · paused"
        case .none, .lapsed: return "No membership"
        case .unknown where !entitlement.member: return "No membership"
        case .trial: return "Coaching · trial"
        case .member, .grace, .cancelling, .unknown: break
        }
        if entitlement.trial.active { return "Coaching · trial" }
        return switch entitlement.planKey {
        case .monthly: "Coaching · monthly"
        case .yearly: "Coaching · yearly"
        case .lifetime: "Coaching · lifetime"
        case .unknown, nil: "Coaching"
        }
    }

    /// "r••••@gmail.com"
    static func masked(email: String) -> String {
        guard let at = email.lastIndex(of: "@"), at > email.startIndex, let first = email.first else { return "••••" }
        return "\(first)••••\(email[at...])"
    }

    /// 8 → "08:00"
    static func hour(_ hour: Int) -> String { String(format: "%02d:00", hour) }
}

extension BoardPreferences.Theme {
    var title: String {
        switch self {
        case .graphite: "Graphite"
        case .walnut: "Walnut"
        case .sage: "Sage"
        case .contrast: "High contrast"
        }
    }

    var note: String {
        switch self {
        case .graphite: "ReplayChess default"
        case .walnut: "Warm, soft contrast"
        case .sage: "Muted green"
        case .contrast: "For low vision and glare"
        }
    }
}

extension AppearancePreferences.Theme {
    var title: String {
        switch self {
        case .light: "Light"
        case .dark: "Dark"
        case .system: "Match system"
        }
    }
}
