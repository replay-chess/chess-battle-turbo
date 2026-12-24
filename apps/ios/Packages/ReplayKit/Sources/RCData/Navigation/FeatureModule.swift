import SwiftUI

/// What a feature gives to the app shell. The shell asks the module named by `route.traits.feature` for the screen, so a
/// feature adds screens without touching the app target.
@MainActor
public protocol FeatureModule {
    associatedtype Screen: View

    /// The screen of one of this feature's routes. The shell adds the top bar, the tab bar's inset and the environment.
    @ViewBuilder static func screen(for route: AppRoute) -> Screen

    /// Called once after launch, when the services exist: warm a cache, listen to a user event.
    static func launch(_ services: AppServices)
}

extension FeatureModule {
    public static func launch(_ services: AppServices) {}
}
