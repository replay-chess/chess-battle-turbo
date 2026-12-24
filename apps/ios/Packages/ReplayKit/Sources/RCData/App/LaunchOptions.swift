import Foundation

/// Launch arguments of debug builds (ARCHITECTURE §2.3). A release build always gets `LaunchOptions()`.
///
///     -RCFixtures member-default a scenario of packages/native-fixtures: recorded answers, a fake member, a frozen clock
///     -RCRoute /train/bank        open this path after launch; "app:account" for a screen without one (AppRoute+Debug)
///     -RCAppearance dark          light | dark | system
///     -RCConsent ask              fixture mode shows the privacy question, as after an install
///     -RCServer local             the server on this Mac (scripts/native/dev-server.sh) instead of the dev site; for test
///                                 runs, which have no launch arguments, also the environment value RC_SERVER
public struct LaunchOptions: Hashable, Sendable {
    public var fixtures: String?
    public var route: String?
    public var appearance: String?
    public var asksConsent: Bool
    public var server: String?

    public init(
        fixtures: String? = nil, route: String? = nil, appearance: String? = nil, asksConsent: Bool = false, server: String? = nil
    ) {
        self.fixtures = fixtures
        self.route = route
        self.appearance = appearance
        self.asksConsent = asksConsent
        self.server = server
    }

    public var usesFixtures: Bool { fixtures != nil }

    #if DEBUG
    /// Reads the arguments and the environment of `ProcessInfo.processInfo`.
    public init(arguments: [String], environment: [String: String] = [:]) {
        func value(_ name: String) -> String? {
            guard let i = arguments.firstIndex(of: name), arguments.indices.contains(i + 1) else { return nil }
            let v = arguments[i + 1]
            return v.isEmpty || v.hasPrefix("-RC") ? nil : v
        }
        self.init(fixtures: value("-RCFixtures"), route: value("-RCRoute"), appearance: value("-RCAppearance"),
            asksConsent: value("-RCConsent") == "ask", server: value("-RCServer") ?? environment["RC_SERVER"])
    }
    #endif
}
