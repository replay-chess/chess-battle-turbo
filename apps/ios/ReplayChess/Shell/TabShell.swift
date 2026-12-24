import RCData
import RCDesign
import SwiftUI

/// How much room the shell's own bars take from a screen.
struct ShellLayout: Equatable {
    /// The rail at the side instead of the tab bar.
    var isWide = false
    /// 0 when there is no tab bar, or when the keyboard covers it.
    var tabBarInset: CGFloat = 0
    /// Inside a sheet: its own ground, and room for the grabber.
    var isSheet = false

    /// Landscape windows from 840 pt on: an iPad on its side, an unfolded phone (`ref/fold`, 904 × 640). An upright iPad
    /// keeps the tab bar, as on the web.
    static func isWide(_ size: CGSize) -> Bool { size.width >= 840 && size.width > size.height }
}

private struct ShellLayoutKey: EnvironmentKey {
    static let defaultValue = ShellLayout()
}

extension EnvironmentValues {
    var shellLayout: ShellLayout {
        get { self[ShellLayoutKey.self] }
        set { self[ShellLayoutKey.self] = newValue }
    }
}

/// The five tabs. Every tab that was opened stays alive with its stack, its scroll positions and its state.
struct TabShell: View {
    let navigator: AppNavigator
    let services: AppServices
    @Environment(\.rcReduceMotion) private var reduceMotion
    @State private var keyboard = KeyboardWatcher()
    @State private var consentHeight: CGFloat = 0

    var body: some View {
        GeometryReader { window in
            let wide = ShellLayout.isWide(CGSize(
                width: window.size.width + window.safeAreaInsets.leading + window.safeAreaInsets.trailing,
                height: window.size.height + window.safeAreaInsets.top + window.safeAreaInsets.bottom))
            let bar = wide ? 0 : RCSize.tabBar
            let card = asksConsent ? consentHeight : 0
            HStack(spacing: 0) {
                if wide { rail }
                tabs(layout: ShellLayout(isWide: wide, tabBarInset: (keyboard.isVisible ? 0 : bar) + card))
                    .overlay(alignment: .bottom) {
                        if asksConsent {
                            ConsentCard(maxHeight: window.size.height * 0.5)
                                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { consentHeight = $0 }
                                .background { if wide { RCColor.surface.ignoresSafeArea(edges: .bottom) } }
                                .padding(.bottom, bar)
                                .transition(.opacity)
                        }
                    }
                    .overlay(alignment: .bottom) { if !wide { tabBar } }
                    .animation(RCMotion.fade.animation(reduceMotion: reduceMotion), value: asksConsent)
                    .rcToastInset(navigator.topRoute.traits.hidesTabBar ? 0 : bar + card)
            }
            .background { shortcuts }
        }
    }

    /// The question about analytics comes once, on Home and on nothing else (`docs/native/analysis/11` §13).
    private var asksConsent: Bool { services.prefs.device.consent == nil && navigator.topRoute == .home }

    /// ⌘1 to ⌘5 and ⌘, with a keyboard. The system lists them while ⌘ is held.
    private var shortcuts: some View {
        ZStack {
            ForEach(Array(AppTab.allCases.enumerated()), id: \.element) { i, tab in
                Button(tab.title) { select(tab) }.keyboardShortcut(KeyEquivalent(Character("\(i + 1)")))
            }
            Button("Settings") { navigator.push(.settings()) }.keyboardShortcut(",")
        }
        .opacity(0)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func tabs(layout: ShellLayout) -> some View {
        ZStack {
            ForEach(AppTab.allCases) { tab in
                if navigator.visited.contains(tab) {
                    let current = tab == navigator.tab
                    TabStack(tab: tab, navigator: navigator)
                        .environment(\.screenActive, current && !navigator.modals.contains(where: \.isFullScreen))
                        .environment(\.tabReselectCount, navigator.reselectCounts[tab] ?? 0)
                        .opacity(current ? 1 : 0)
                        .allowsHitTesting(current)
                        .accessibilityHidden(!current)
                        .zIndex(current ? 1 : 0)
                }
            }
        }
        .environment(\.shellLayout, layout)
    }

    // MARK: Bars

    private var items: [RCTabItem<AppTab>] {
        AppTab.allCases.map { tab in
            // Not `trainDot`: that is also true for cards that are due, and those get no dot (`apps/web` useTrainDot.ts).
            let dot = tab == .train && services.session.flag("weakness") && services.session.me?.badges?.weaknessReady == true
            return RCTabItem(id: tab, title: tab.title, icon: tab.icon, badge: dot ? "New weakness profile" : nil)
        }
    }

    private func select(_ tab: AppTab) {
        if tab != navigator.tab { services.haptics.play(.select) }
        navigator.tapTab(tab)
    }

    /// It slides away under a screen that takes the whole phone, and comes back with the screen below.
    private var tabBar: some View {
        let hidden = navigator.topRoute.traits.hidesTabBar
        return RCTabBar(items, selection: navigator.tab, onSelect: select)
            .modifier(SlideDown(isDown: hidden))
            .ignoresSafeArea(.keyboard)
            .accessibilityHidden(hidden)
    }

    private var rail: some View {
        RCNavRail(items, selection: navigator.tab, onLogo: { select(.home) }, onSelect: select) {
            VStack(spacing: RCSpacing.s8) {
                AccountButton()
                Button { navigator.push(.settings()) } label: {
                    RCIcon.settings.view(size: RCSize.iconControlBar)
                        .foregroundStyle(RCColor.textSoft)
                        .frame(width: RCSize.touchTarget, height: RCSize.touchTarget)
                        .background(RCColor.surface)
                        .border(RCColor.borderStrong, width: RCStroke.hairline)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Settings")
            }
        }
        .ignoresSafeArea(.keyboard)
    }
}

private struct TabStack: View {
    let tab: AppTab
    let navigator: AppNavigator

    var body: some View {
        let root = navigator.roots[tab] ?? tab.root
        let stack = navigator.stacks[tab] ?? []
        NavigationStack(path: navigator.stack(tab)) {
            RouteScreen(route: root, isTop: stack.isEmpty)
                .id(navigator.rootVersions[tab] ?? 0)
                .navigationDestination(for: AppRoute.self) { route in
                    RouteScreen(route: route, isTop: stack.last == route, below: below(route, stack, root))
                }
        }
    }

    private func below(_ route: AppRoute, _ stack: [AppRoute], _ root: AppRoute) -> AppRoute {
        guard let i = stack.lastIndex(of: route), i > 0 else { return root }
        return stack[i - 1]
    }
}

/// Moves the bar out through the bottom edge, together with its safe area.
private struct SlideDown: ViewModifier {
    let isDown: Bool
    @Environment(\.rcReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .visualEffect { [isDown] view, bar in
                view.offset(y: isDown ? bar.size.height + bar.safeAreaInsets.bottom + 60 : 0)
            }
            .animation(RCMotion.sheet.animation(reduceMotion: reduceMotion), value: isDown)
    }
}

extension AppTab {
    var icon: RCIcon {
        switch self {
        case .home: .tabHome
        case .play: .tabPlay
        case .train: .tabTrain
        case .learn: .tabLearn
        case .review: .tabReview
        }
    }
}
