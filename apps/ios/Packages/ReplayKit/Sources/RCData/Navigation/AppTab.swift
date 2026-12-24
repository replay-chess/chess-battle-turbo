import Foundation

/// The five tabs (ARCHITECTURE R7). Profile and Settings open from the avatar, Tournaments from Play and Home.
public enum AppTab: String, CaseIterable, Codable, Hashable, Sendable, Identifiable {
    case home, play, train, learn, review

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .home: "Home"
        case .play: "Play"
        case .train: "Train"
        case .learn: "Learn"
        case .review: "Review"
        }
    }

    /// The screen at the bottom of the tab's stack.
    public var root: AppRoute {
        switch self {
        case .home: .home
        case .play: .play()
        case .train: .train
        case .learn: .legends
        case .review: .games()
        }
    }
}

/// The module that draws a route.
public enum AppFeature: String, CaseIterable, Hashable, Sendable {
    case auth, home, play, game, train, review, coach, learn, profile, settings, tournaments, membership
}
