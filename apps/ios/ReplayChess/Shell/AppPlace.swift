import Foundation
import RCData

/// Where the person was when the app went to the background: the tab, and the screens in every tab. Kept in the person's own
/// folder, which goes at sign-out.
struct AppPlace: Codable, Equatable {
    static let file = "place"
    /// Later than this, Home is the better start: it says what is next.
    private static let keptFor: TimeInterval = 3 * 60 * 60

    struct Tab: Codable, Equatable {
        var root: String
        var stack: [String]
    }

    /// `AppModel.windowID` of the run that kept it.
    var window: String
    var savedAt: Date
    var tab: AppTab
    var tabs: [String: Tab]

    func isFresh(_ now: Date) -> Bool { (0...Self.keptFor).contains(now.timeIntervalSince(savedAt)) }
}

extension AppRoute {
    /// A search for an opponent must not start again by itself, and an answer is used once.
    var isKept: Bool {
        switch self {
        case .queue, .lichessCallback, .notFound: false
        default: webPath != nil
        }
    }
}

extension AppNavigator {
    func place(window: String, now: Date) -> AppPlace {
        var tabs: [String: AppPlace.Tab] = [:]
        for tab in visited {
            let stack = stacks[tab] ?? []
            tabs[tab.rawValue] = AppPlace.Tab(
                root: (roots[tab] ?? tab.root).webPath ?? "", stack: stack.prefix(while: \.isKept).compactMap(\.webPath))
        }
        return AppPlace(window: window, savedAt: now, tab: tab, tabs: tabs)
    }
}
