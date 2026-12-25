import SwiftUI

// Classic keys instead of `@Entry`: the defaults are main-actor objects. SwiftUI reads the environment of a view on the
// main actor, and a default is only made when a view runs outside the app (a preview, a snapshot).

private struct ServicesKey: EnvironmentKey {
    static let defaultValue: AppServices = MainActor.assumeIsolated { AppServices() }
}

private struct NavigatorKey: EnvironmentKey {
    static let defaultValue: any Navigator = MainActor.assumeIsolated { DetachedNavigator() }
}

private struct ScreenActiveKey: EnvironmentKey {
    static let defaultValue = true
}

private struct TabReselectKey: EnvironmentKey {
    static let defaultValue = 0
}

private struct ShellRailKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// The app's services. Outside the app: everything unavailable.
    public var services: AppServices {
        get { self[ServicesKey.self] }
        set { self[ServicesKey.self] = newValue }
    }

    /// Where a screen goes next. Outside the app: does nothing.
    public var navigator: any Navigator {
        get { self[NavigatorKey.self] }
        set { self[NavigatorKey.self] = newValue }
    }

    /// Grows each time the current tab is tapped while its first screen shows: scroll to the top on a change.
    public var tabReselectCount: Int {
        get { self[TabReselectKey.self] }
        set { self[TabReselectKey.self] = newValue }
    }

    /// The wide layout: the tabs are a rail at the side, and a tab's first screen has no brand bar. It has to offer the
    /// buttons of that bar itself.
    public var shellHasRail: Bool {
        get { self[ShellRailKey.self] }
        set { self[ShellRailKey.self] = newValue }
    }

    /// False while the screen's tab is not the current one, or a full-screen cover hides it. Tabs keep their screens
    /// alive, so `onDisappear` does not run on a tab change: stop clocks, polling and animations on this value.
    public var screenActive: Bool {
        get { self[ScreenActiveKey.self] }
        set { self[ScreenActiveKey.self] = newValue }
    }
}
