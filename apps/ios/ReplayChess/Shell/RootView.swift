import RCBoard
import RCData
import RCDesign
import SwiftUI

/// The window: the screen that `RootScreen` names, the sheets and covers above it, and everything that every screen
/// inherits.
struct RootView: View {
    let app: AppModel
    @Environment(\.scenePhase) private var phase
    /// The key to `AppModel.savePlace`. The system keeps it for the next start, and forgets it when the person closes the app.
    /// It is there from the start: what changes on the way to the background comes too late to be kept.
    @SceneStorage("place") private var place: String?

    var body: some View {
        let navigator = app.navigator
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background { RCColor.bg.ignoresSafeArea() }
            .rcToastHost(app.toasts)
            .modifier(Modals(navigator: navigator, toasts: app.toasts, level: 0))
            .rcSheet(isPresented: endedIsShown, isClosable: false) {
                if let ended = app.ended {
                    SessionEndedPanel(
                        ended: ended, again: { app.closeEndedSession(keepsPlace: true) }, other: { app.closeEndedSession(keepsPlace: false) })
                }
            }
            .environment(app)
            .environment(\.isOffline, app.connectivity.isOffline)
            .environment(\.services, app.services)
            .environment(\.navigator, navigator)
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
            .onChange(of: app.rootInputs, initial: true) {
                if place != app.placeKey {
                    app.start(after: place)
                    place = app.placeKey
                }
                app.updateRoot()
            }
            .task(id: app.services.session.me?.user.ref) { await app.viewerChanged(app.services.session.me?.user.ref) }
            .onChange(of: app.services.prefs.device.consent, initial: true) { _, consent in
                app.services.analytics.setConsent(consent)
            }
            .task(id: phase) { if phase == .active { await app.becameActive() } }
            .onChange(of: phase) {
                guard phase == .background else { return }
                app.savePlace()
                app.wentToBackground()
            }
    }

    @ViewBuilder private var content: some View {
        #if DEBUG
        if let gallery = app.options.route.flatMap(RCGallery.Target.init(route:)) { RCGallery(gallery) } else { root }
        #else
        root
        #endif
    }

    private var endedIsShown: Binding<Bool> { Binding { app.ended != nil } set: { _ in } }

    @ViewBuilder private var root: some View {
        switch app.navigator.root {
        case .launching: LaunchView()
        case .signedOut: GuestStack(navigator: app.navigator)
        case .onboarding(let step): RouteScreen(route: .onboarding(step))
        case .main: TabShell(navigator: app.navigator, services: app.services)
        case .unreachable: UnreachableScreen(session: app.services.session)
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
    @State private var isSlow = false

    var body: some View {
        ZStack {
            Color("LaunchBackground").ignoresSafeArea()
            Image("LaunchMark").accessibilityHidden(true)
            // Only where nothing is stored and the network is slow.
            if isSlow { RCSpinner(size: RCSize.iconTab).offset(y: 110) }
        }
        .ignoresSafeArea()
        .task { if (try? await Task.sleep(for: .seconds(2))) != nil { isSlow = true } }
        .accessibilityElement()
        .accessibilityLabel("Loading ReplayChess")
    }
}

/// Signed out: the sign-in screen, with public screens above it (ARCHITECTURE R24). `AuthFeature` shows the ways in:
/// `navigator.push(.legends)`, `.openings`, `.tournaments()`.
private struct GuestStack: View {
    @Bindable var navigator: AppNavigator

    var body: some View {
        NavigationStack(path: navigator.guestPath) {
            RouteScreen(route: .signIn, isTop: navigator.guestStack.isEmpty)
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
            .rcSheet(item: navigator.modal(at: level, .panel), title: \.panelTitle) { modal in
                FeatureScreens(route: modal.root)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("screen-\(modal.root.name)")
                    .modifier(Modals(navigator: navigator, toasts: toasts, level: level + 1))
            }
            .sheet(item: navigator.modal(at: level, .sheet)) { screen($0) }
            .fullScreenCover(item: navigator.modal(at: level, .cover)) { screen($0) }
    }

    private func screen(_ modal: AppNavigator.Modal) -> some View {
        ModalScreen(navigator: navigator, toasts: toasts, modal: modal, level: level)
    }
}

extension AppNavigator.Modal {
    /// The questions have a title of their own, in the serif.
    fileprivate var panelTitle: String? {
        switch root {
        case .notificationPrompt, .offline: nil
        default: root.traits.title
        }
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
