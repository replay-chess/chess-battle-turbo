import Foundation

/// How a screen moves on. The app shell implements it; screens get it from `@Environment(\.navigator)`.
///
/// Every call respects the route's traits: a sheet route is presented and an immersive one hides the tab bar, whichever
/// of `push`, `present` and `open` was used.
@MainActor
public protocol Navigator: AnyObject, Sendable {
    /// On top of the current screen: in the current tab, or inside the sheet that is open. Two kinds of screens go
    /// elsewhere: a tab's first screen opens in its own tab, and one that hides the tab bar closes the sheets first.
    /// A row of the account sheet that leads into the app calls `dismiss()` before `push`.
    func push(_ route: AppRoute)
    /// As a sheet, or full screen when the route says so.
    func present(_ route: AppRoute)
    /// In place of the current screen: after a rematch, after a search that found a game.
    func replace(_ route: AppRoute)
    /// Back one screen; closes a sheet or cover when it is at its first screen.
    func pop()
    func popToRoot()
    /// Closes the top sheet or cover.
    func dismiss()
    func switchTab(_ tab: AppTab)
    func showPaywall(_ reason: PaywallReason, context: PaywallContext)
    /// Outside the app: the App Store, the system's Settings, somebody else's site.
    func openSystemURL(_ url: URL)
    /// A web path from an answer (`cta.href`): the matching screen in its own tab, or our site in the in-app browser.
    func open(path: String)
    /// What opens as soon as somebody has signed in, for the note on the sign-in screen. Nil when nothing waits.
    var routeAfterSignIn: AppRoute? { get }
}

extension Navigator {
    public func showPaywall(_ reason: PaywallReason) { showPaywall(reason, context: .coaching) }
    public var routeAfterSignIn: AppRoute? { nil }
}

/// Goes nowhere. The default outside the app.
@MainActor
public final class DetachedNavigator: Navigator {
    public init() {}
    public func push(_ route: AppRoute) {}
    public func present(_ route: AppRoute) {}
    public func replace(_ route: AppRoute) {}
    public func pop() {}
    public func popToRoot() {}
    public func dismiss() {}
    public func switchTab(_ tab: AppTab) {}
    public func showPaywall(_ reason: PaywallReason, context: PaywallContext) {}
    public func openSystemURL(_ url: URL) {}
    public func open(path: String) {}
}
