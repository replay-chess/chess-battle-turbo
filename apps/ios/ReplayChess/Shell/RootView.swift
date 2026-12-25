import RCBoard
import RCData
import RCDesign
import RCFeatureAuth
import SwiftUI

/// The window: the screen that `RootScreen` names, the sheets and covers above it, and everything that every screen
/// inherits.
struct RootView: View {
    let app: AppModel
    @Environment(\.scenePhase) private var phase

    var body: some View {
        let navigator = app.navigator
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background { RCColor.bg.ignoresSafeArea() }
            .rcToastHost(app.toasts)
            .modifier(Modals(navigator: navigator, toasts: app.toasts, level: 0))
            .modifier(Browser(navigator: navigator))
            .environment(\.services, app.services)
            .environment(\.navigator, navigator)
            .environment(\.stepUp, AuthFeature.stepUp)
            .modifier(DesignSettings(services: app.services))
            .tint(RCColor.accent)
            .preferredColorScheme(colorScheme)
            #if DEBUG
            .onAppear { DebugSignals.ready() }
            #endif
            .onOpenURL { app.open($0) }
            .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                if let url = activity.webpageURL { app.open(url) }
            }
            // Also at the start: the session can be restored before the first frame.
            .onChange(of: app.rootInputs, initial: true) { app.updateRoot() }
            .task(id: app.services.session.me?.user.ref) { await app.viewerChanged(app.services.session.me?.user.ref) }
            .onChange(of: app.services.prefs.device.consent, initial: true) { _, consent in
                app.services.analytics.setConsent(consent)
            }
            .task(id: phase) { if phase == .active { await app.becameActive() } }
            .onChange(of: phase) { if phase == .background { app.wentToBackground() } }
    }

    @ViewBuilder private var content: some View {
        #if DEBUG
        if let gallery = app.options.route.flatMap(RCGallery.Target.init(route:)) { RCGallery(gallery) } else { root }
        #else
        root
        #endif
    }

    @ViewBuilder private var root: some View {
        switch app.navigator.root {
        case .launching: LaunchView()
        case .signedOut: GuestStack(navigator: app.navigator)
        case .onboarding(let step): RouteScreen(route: .onboarding(step))
        case .main: TabShell(navigator: app.navigator, services: app.services)
        case .unreachable: UnreachableView(session: app.services.session)
        case .maintenance: RouteScreen(route: .maintenance)
        case .updateRequired: RouteScreen(route: .updateRequired)
        }
    }

    private var colorScheme: ColorScheme? {
        let theme = app.options.appearance.flatMap(AppearancePreferences.Theme.init(rawValue:)) ?? app.services.prefs.value.appearance.theme
        return switch theme {
        case .light: .light
        case .dark: .dark
        case .system: nil
        }
    }
}

/// The same picture as the launch screen of Info.plist, so that nothing jumps while the session is restored.
private struct LaunchView: View {
    var body: some View {
        ZStack {
            Color("LaunchBackground").ignoresSafeArea()
            Image("LaunchMark").accessibilityHidden(true)
        }
        .ignoresSafeArea()
        .accessibilityElement()
        .accessibilityLabel("Loading ReplayChess")
    }
}

/// Signed in, but the server does not answer and this device has nothing stored.
private struct UnreachableView: View {
    let session: any SessionStoreProtocol
    @State private var isTrying = false

    var body: some View {
        VStack(spacing: RCSpacing.s16) {
            RCIcon.offline.view(size: RCSize.iconEmpty).foregroundStyle(RCColor.textSoft)
            Text("Couldn't Load Your Account").rcTextStyle(RCType.cardSerif).foregroundStyle(RCColor.text)
            Text("Check your connection and try again.").rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            Button {
                isTrying = true
                Task {
                    try? await session.refresh()
                    isTrying = false
                }
            } label: {
                Text(isTrying ? "Trying Again…" : "Try Again")
                    .rcTextStyle(RCType.button)
                    .foregroundStyle(RCColor.onAccent)
                    .padding(.horizontal, RCSpacing.buttonPaddingPrimary)
                    .frame(minHeight: RCSize.buttonLarge)
                    .background(RCColor.accent)
            }
            .buttonStyle(.plain)
            .disabled(isTrying)
        }
        .multilineTextAlignment(.center)
        .padding(RCSpacing.screenMargin)
    }
}

/// Signed out: the sign-in screen, with public screens above it (ARCHITECTURE R24). `AuthFeature` shows the ways in:
/// `navigator.push(.legends)`, `.openings`, `.tournaments()`.
private struct GuestStack: View {
    @Bindable var navigator: AppNavigator

    var body: some View {
        NavigationStack(path: navigator.guestPath) {
            RouteScreen(route: .signIn, isTop: navigator.guestStack.isEmpty)
                .environment(\.isGuestRoot, true)
                .navigationDestination(for: AppRoute.self) { route in
                    RouteScreen(route: route, isTop: navigator.guestStack.last == route, below: below(route))
                }
        }
    }

    private func below(_ route: AppRoute) -> AppRoute {
        guard let i = navigator.guestStack.lastIndex(of: route), i > 0 else { return .signIn }
        return navigator.guestStack[i - 1]
    }
}

/// The sheets and covers. Each one presents the next, because a view can only present one at a time.
struct Modals: ViewModifier {
    let navigator: AppNavigator
    let toasts: RCToastCenter
    let level: Int

    func body(content: Content) -> some View {
        content
            .sheet(item: navigator.modal(at: level, fullScreen: false)) { screen($0) }
            .fullScreenCover(item: navigator.modal(at: level, fullScreen: true)) { screen($0) }
    }

    private func screen(_ modal: AppNavigator.Modal) -> some View {
        ModalScreen(navigator: navigator, toasts: toasts, modal: modal, level: level)
    }
}

private struct ModalScreen: View {
    let navigator: AppNavigator
    let toasts: RCToastCenter
    let modal: AppNavigator.Modal
    let level: Int

    var body: some View {
        let path = navigator.modalPath(modal.id)
        NavigationStack(path: path) {
            RouteScreen(route: modal.root, isTop: path.wrappedValue.isEmpty)
                .navigationDestination(for: AppRoute.self) { route in
                    RouteScreen(route: route, isTop: path.wrappedValue.last == route, below: below(route, in: path.wrappedValue))
                }
        }
        .environment(\.shellLayout, ShellLayout(isSheet: !modal.isFullScreen))
        // Square, with the design's own grabber (`05` §10 "Sheet"). A sheet chooses its heights itself with
        // `presentationDetents`; without them it is as tall as the system's large sheet.
        .overlay(alignment: .top) {
            if !modal.isFullScreen {
                Capsule().fill(RCColor.borderStrong).frame(width: RCSize.grabberWidth, height: RCSize.grabberHeight)
                    .padding(.top, RCSpacing.s8).accessibilityHidden(true)
            }
        }
        .presentationCornerRadius(0)
        .presentationDragIndicator(.hidden)
        .presentationBackground(RCColor.surface)
        .rcToastHost(toasts)
        .modifier(Modals(navigator: navigator, toasts: toasts, level: level + 1))
    }

    private func below(_ route: AppRoute, in path: [AppRoute]) -> AppRoute {
        guard let i = path.lastIndex(of: route), i > 0 else { return modal.root }
        return path[i - 1]
    }
}
