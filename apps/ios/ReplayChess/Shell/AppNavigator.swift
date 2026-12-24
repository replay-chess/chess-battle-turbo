import Observation
import RCData
import SwiftUI
import UIKit

/// Where the person is: a stack per tab, a stack for guests, and the sheets and covers above them.
@MainActor @Observable
final class AppNavigator: Navigator {
    /// One sheet or cover with a stack of its own.
    struct Modal: Identifiable, Equatable {
        let id = UUID()
        let root: AppRoute
        var path: [AppRoute] = []
        var isFullScreen: Bool { root.traits.presentation == .fullScreen }
        /// One of the shell's own short sheets (`rcSheet`), without a stack: it closes before another screen opens.
        var isPanel: Bool {
            switch root {
            case .account, .privacyChoices, .notificationPrompt, .offline: true
            default: false
            }
        }
        var style: Style { isFullScreen ? .cover : isPanel ? .panel : .sheet }
        enum Style { case cover, sheet, panel }
    }

    private(set) var root = RootScreen.launching
    private(set) var tab = AppTab.home
    /// Tabs that were opened once; only these have views.
    private(set) var visited: Set<AppTab> = []
    /// The first screen of each tab: its usual one, or the same screen with a link's parameters.
    private(set) var roots = Dictionary(uniqueKeysWithValues: AppTab.allCases.map { ($0, $0.root) })
    /// Changes when a link replaces a tab's first screen, so that the screen starts anew.
    private(set) var rootVersions: [AppTab: Int] = [:]
    private(set) var reselectCounts: [AppTab: Int] = [:]
    private(set) var stacks: [AppTab: [AppRoute]] = [:]
    /// Screens above the sign-in screen: public ones only.
    private(set) var guestStack: [AppRoute] = []
    private(set) var modals: [Modal] = []
    /// Opened as soon as somebody is signed in and set up.
    private(set) var pending: AppRoute?
    /// The app's last word before a sheet or cover opens.
    @ObservationIgnored var mayPresent: (AppRoute) -> Bool = { _ in true }

    private let router: LinkRouter
    private let analytics: any AnalyticsProtocol
    private let openExternally: @MainActor (URL) -> Void

    init(
        router: LinkRouter, analytics: any AnalyticsProtocol = NoAnalytics(),
        openExternally: @escaping @MainActor (URL) -> Void = { UIApplication.shared.open($0) }
    ) {
        self.router = router
        self.analytics = analytics
        self.openExternally = openExternally
    }

    // MARK: Root

    func setRoot(_ next: RootScreen) {
        guard next != root else { return }
        let before = root
        root = next
        // Who signs in from a public screen comes back to it.
        if before == .signedOut { pending = pending ?? guestStack.last }
        switch next {
        case .main:
            visited.insert(tab)
            if case .onboarding = before { reset(keepingPending: true) }
            guestStack = []
            modals = []
            if let route = pending {
                pending = nil
                open(route)
            }
        case .signedOut:
            // Somebody signed out: nothing of theirs stays on screen or waits.
            if before != .launching { reset(keepingPending: false) }
            if let route = pending, route.traits.access == .anyone {
                pending = nil
                open(route)
            }
        case .onboarding:
            modals = []
        case .launching, .unreachable, .maintenance, .updateRequired: break
        }
    }

    private func reset(keepingPending: Bool) {
        tab = .home
        visited = root == .main ? [.home] : []
        roots = Dictionary(uniqueKeysWithValues: AppTab.allCases.map { ($0, $0.root) })
        stacks = [:]
        guestStack = []
        modals = []
        if !keepingPending { pending = nil }
    }

    // MARK: Links

    /// False when the link leads nowhere in this build.
    @discardableResult func open(link: String) -> Bool { go(router.target(link)) }
    @discardableResult func open(url: URL) -> Bool { go(router.target(url)) }

    private func go(_ target: LinkTarget?) -> Bool {
        switch target {
        case .route(let route): open(route)
        // Bad ids in a link that belongs to the app. Anything else is a page that only the web has.
        case .web(let url) where Self.isOurs(url): return false
        case .web(let url), .external(let url): openExternally(url)
        case nil: return false
        }
        return true
    }

    /// What the app claims of the site (`apps/web/lib/native/association.ts`), without the shared reviews, which have no
    /// screen here.
    private static let families: Set<String> = [
        "play", "queue", "challenge", "join", "s", "game", "tournaments", "t", "join-tournament", "review", "train", "games", "settings",
        "onboarding", "home", "coach", "practice", "learn", "legends", "openings", "analysis", "u", "p", "profile", "native",
    ]

    private static func isOurs(_ url: URL) -> Bool {
        guard let first = url.path().split(separator: "/").first else { return true }
        return families.contains(String(first)) || first.hasPrefix("@")
    }

    /// Opens a route from outside a screen (a link, a push) in its own tab.
    func open(_ route: AppRoute) {
        let traits = route.traits
        switch root {
        case .launching, .unreachable, .maintenance, .updateRequired:
            pending = route
        case .onboarding:
            // The set-up is not left for a link; a Lichess answer belongs to it.
            if case .lichessCallback = route { present(route) } else { pending = route }
        case .signedOut:
            openAsGuest(route)
        case .main:
            guard traits.presentation == .push else { return present(route) }
            modals = []
            let target = traits.tab ?? tab
            visited.insert(target)
            tab = target
            if traits.topBar == .brand {
                stacks[target] = []
                if roots[target] != route {
                    roots[target] = route
                    rootVersions[target, default: 0] += 1
                }
            } else if stacks[target]?.last != route {
                stacks[target, default: []].append(route)
            }
            analytics.screen(route.name)
        }
    }

    private func openAsGuest(_ route: AppRoute) {
        switch route {
        case .signIn: guestStack = []
        case _ where route.traits.presentation != .push && route.traits.access == .anyone: present(route)
        case _ where route.traits.access == .anyone:
            if guestStack.last != route { guestStack.append(route) }
            analytics.screen(route.name)
        default: askToSignIn(for: route)
        }
    }

    /// Back to the sign-in screen; the route opens afterwards.
    private func askToSignIn(for route: AppRoute) {
        pending = route
        guestStack = []
        modals = []
    }

    // MARK: Navigator

    func push(_ route: AppRoute) {
        let traits = route.traits
        guard traits.presentation == .push else { return present(route) }
        closePanels()
        if root == .main {
            // A tab's first screen has no way back, so it opens in its own tab.
            if traits.topBar == .brand { return open(route) }
            // A game or a review never plays inside a sheet.
            if traits.hidesTabBar { modals = [] }
        }
        if let top = modals.indices.last {
            modals[top].path.append(route)
            analytics.screen(route.name)
            return
        }
        switch root {
        case .main:
            stacks[tab, default: []].append(route)
            analytics.screen(route.name)
        case .signedOut: openAsGuest(route)
        default: pending = route
        }
    }

    func present(_ route: AppRoute) {
        guard mayPresent(route) else { return }
        if root == .signedOut {
            if route == .signIn, guestStack.isEmpty { return modals = [] }
            if route.traits.access != .anyone { return askToSignIn(for: route) }
        }
        guard modals.last?.root != route else { return }
        modals.append(Modal(root: route))
        analytics.screen(route.name)
    }

    func replace(_ route: AppRoute) {
        guard route.traits.presentation == .push else {
            if !modals.isEmpty { modals.removeLast() }
            return present(route)
        }
        closePanels()
        if let top = modals.indices.last {
            // The first screen of a cover is the cover itself.
            guard !modals[top].path.isEmpty else {
                modals.removeLast()
                return push(route)
            }
            modals[top].path[modals[top].path.count - 1] = route
        } else if root == .main {
            if stacks[tab, default: []].isEmpty { stacks[tab] = [route] } else { stacks[tab]![stacks[tab]!.count - 1] = route }
        } else if root == .signedOut {
            if !guestStack.isEmpty { guestStack.removeLast() }
            openAsGuest(route)
        }
        analytics.screen(route.name)
    }

    private func closePanels() {
        while modals.last?.isPanel == true { modals.removeLast() }
    }

    func pop() {
        if let top = modals.indices.last {
            if modals[top].path.isEmpty { modals.removeLast() } else { modals[top].path.removeLast() }
        } else if root == .main {
            if stacks[tab]?.isEmpty == false { stacks[tab]?.removeLast() }
        } else if !guestStack.isEmpty {
            guestStack.removeLast()
        }
    }

    func popToRoot() {
        modals = []
        if root == .main { stacks[tab] = [] } else { guestStack = [] }
    }

    func dismiss() {
        if !modals.isEmpty { modals.removeLast() }
    }

    func switchTab(_ next: AppTab) {
        modals = []
        visited.insert(next)
        tab = next
    }

    func showPaywall(_ reason: PaywallReason, context: PaywallContext) {
        // One paywall is enough, whatever failed at the same time.
        if case .paywall = modals.last?.root { return }
        present(.paywall(reason, context: context))
    }

    func openSystemURL(_ url: URL) { openExternally(url) }

    func open(path: String) { open(link: path) }

    // MARK: The place

    /// Opens after the next sign-in, unless a link waits already.
    func wait(for route: AppRoute) { pending = pending ?? route }

    /// The screen that somebody whose session ended comes back to.
    var placeToReturn: AppRoute? { root == .main && topRoute.isKept ? topRoute : nil }

    /// Before the first `.main`: the tabs as they were.
    func restore(_ place: AppPlace) {
        for tab in AppTab.allCases {
            guard let kept = place.tabs[tab.rawValue] else { continue }
            if let root = router.route(kept.root), root.traits.topBar == .brand, root.traits.tab == tab { roots[tab] = root }
            // The first one that this build cannot open ends the stack.
            stacks[tab] = Array(kept.stack.map(router.route).prefix { $0 != nil }.compactMap(\.self))
        }
        tab = place.tab
    }

    // MARK: For the shell's views

    /// A tap in the tab bar: another tab keeps its place; the current one goes back to its first screen, then to its top.
    func tapTab(_ next: AppTab) {
        if next != tab {
            switchTab(next)
        } else if stacks[tab]?.isEmpty == false {
            stacks[tab] = []
        } else {
            reselectCounts[tab, default: 0] += 1
        }
    }

    func stack(_ tab: AppTab) -> Binding<[AppRoute]> {
        Binding { self.stacks[tab] ?? [] } set: { self.stacks[tab] = $0 }
    }

    var guestPath: Binding<[AppRoute]> { Binding { self.guestStack } set: { self.guestStack = $0 } }

    /// The person closed the panel at `level`, or whatever lies above it.
    func modal(at level: Int, _ style: Modal.Style) -> Binding<Modal?> {
        Binding {
            guard self.modals.indices.contains(level), self.modals[level].style == style else { return nil }
            return self.modals[level]
        } set: { value in
            // SwiftUI writes nil when the person drags a sheet away. The state may already be ahead of it.
            guard value == nil, self.modals.indices.contains(level), self.modals[level].style == style else { return }
            self.modals.removeSubrange(level...)
        }
    }

    func modalPath(_ id: UUID) -> Binding<[AppRoute]> {
        Binding {
            self.modals.first { $0.id == id }?.path ?? []
        } set: { path in
            if let i = self.modals.firstIndex(where: { $0.id == id }) { self.modals[i].path = path }
        }
    }

    /// The route on top of the current tab.
    var topRoute: AppRoute { stacks[tab]?.last ?? roots[tab] ?? tab.root }

    /// The link's screen is the one on top now; its parameters do not matter.
    func isShowing(link: String) -> Bool {
        guard root == .main, let route = router.route(link) else { return false }
        func screen(_ route: AppRoute) -> String? { route.webPath?.split(separator: "?").first.map(String.init) }
        let top = modals.last.map { $0.path.last ?? $0.root } ?? topRoute
        return route.name == top.name && screen(route) == screen(top)
    }

    var isShowingGame: Bool { if case .game = topRoute, root == .main { true } else { false } }
}
