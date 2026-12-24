import RCData
import RCDesign
import SwiftUI

/// One screen in a stack: the feature's view between the top bar and the tab bar.
struct RouteScreen: View {
    let route: AppRoute
    /// It is the screen the person sees in its stack.
    var isTop = true
    /// The screen below; its name labels the back button.
    var below: AppRoute?

    @Environment(\.shellLayout) private var layout
    @Environment(\.screenActive) private var stackIsActive
    @State private var barIsHidden = false
    @State private var noticeHeight: CGFloat = 0

    var body: some View {
        let traits = route.traits
        FeatureScreens(route: route)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            // For UI tests: "screen-mistakeBank".
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("screen-\(route.name)")
            .safeAreaPadding(.top, (showsBar(traits) ? RCSize.topBar : 0) + noticeHeight + grabberInset)
            .safeAreaPadding(.bottom, traits.hidesTabBar ? 0 : layout.tabBarInset)
            .overlayPreferenceValue(TopBarItemsKey.self, alignment: .top) { items in
                VStack(spacing: 0) {
                    if showsBar(traits) { TopBar(route: route, below: below, items: items, ground: ground) }
                    if traits.topBar != .none, !layout.isSheet {
                        NoticeArea(isRoot: traits.topBar == .brand, route: route)
                            .background { RCColor.bg.ignoresSafeArea(edges: showsBar(traits) ? [] : .top) }
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { noticeHeight = $0 }
                    }
                }
                .padding(.top, grabberInset)
            }
            .onPreferenceChange(TopBarHiddenKey.self) { hidden in
                MainActor.assumeIsolated { barIsHidden = hidden }
            }
            .background { ground.ignoresSafeArea() }
            .toolbar(.hidden, for: .navigationBar)
            .background { SwipeBack(isEnabled: traits.allowsSwipeBack) }
            .environment(\.screenActive, stackIsActive && isTop)
    }

    private var ground: Color { layout.isSheet ? RCColor.surface : RCColor.bg }
    private var grabberInset: CGFloat { layout.isSheet ? RCSpacing.s8 + RCSize.grabberHeight + RCSpacing.s8 : 0 }

    /// A tab's first screen that a guest opened above the sign-in screen needs a way back.
    private func bar(_ traits: RouteTraits) -> RouteTopBar { traits.topBar == .brand && below != nil ? .detail : traits.topBar }

    private func showsBar(_ traits: RouteTraits) -> Bool {
        switch bar(traits) {
        case .none: false
        // The rail has the logo and the avatar.
        case .brand: !barIsHidden && !layout.isWide
        case .detail: !barIsHidden
        }
    }
}

private struct TopBar: View {
    let route: AppRoute
    let below: AppRoute?
    let items: TopBarItems
    let ground: Color
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator

    var body: some View {
        Group {
            if route.traits.topBar == .brand, below == nil {
                RCTopBar(.brand { navigator.switchTab(.home) }) {
                    items.trailing
                    AccountButton()
                }
            } else {
                RCTopBar(
                    .back(label: items.backLabel ?? below?.traits.title ?? "Back") {
                        if let action = items.backAction { action() } else { navigator.pop() }
                    }, title: items.title ?? route.traits.title, ground: ground
                ) { items.trailing }
            }
        }
    }
}

struct AccountButton: View {
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator

    var body: some View {
        let user = services.session.me?.user
        RCAccountButton(name: user?.name, imageURL: user?.avatarUrl.flatMap(URL.init(string:))) {
            navigator.present(.account)
        }
    }
}
