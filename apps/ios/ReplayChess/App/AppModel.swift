import Foundation
import Observation
import RCBoard
import RCData
import RCDesign
import RCRealtime
import UIKit

/// The app's own state: the services, where the person is, and what covers the screen.
@MainActor @Observable
final class AppModel {
    let config: AppConfig
    let options: LaunchOptions
    let services: AppServices
    let navigator: AppNavigator
    let push: PushCenter
    private let parts: AppParts
    /// Short messages above everything: `@Environment(\.toasts) var toasts`, then `toasts?.show("Link copied.", kind: .success)`.
    let toasts = RCToastCenter()
    /// The person's own room on the socket: it opens and closes the connection with the session, keeps the membership and the
    /// badges up to date, and follows the app to the background and back.
    private let events: UserEvents?
    /// Whose messages are on the screen.
    private var viewer: String?

    convenience init(config: AppConfig, options: LaunchOptions, services: AppServices, push: PushCenter = PushCenter()) {
        self.init(config: config, options: options, parts: AppParts(services: services), push: push)
    }

    init(config: AppConfig, options: LaunchOptions, parts: AppParts, push: PushCenter) {
        self.config = config
        self.options = options
        self.parts = parts
        services = parts.services
        self.push = push
        navigator = AppNavigator(router: LinkRouter(config: config), analytics: services.analytics)
        events = UserEvents(services)
        RCFonts.register()
        events?.onNotice = { [weak self] in self?.show($0) }
        events?.start()
        updateRoot()
        #if DEBUG
        if let link = options.route, RCGallery.Target(route: link) == nil {
            if let route = AppRoute(debugName: link) { navigator.open(route) } else { navigator.open(link: link) }
        }
        #endif
        FeatureScreens.launch(services)
    }

    /// Reads the build's configuration and the launch arguments. A build without a complete configuration stops here,
    /// before anybody can use it.
    static func make(push: PushCenter, info: [String: Any] = Bundle.main.infoDictionary ?? [:], arguments: [String] = ProcessInfo.processInfo.arguments) -> AppModel {
        var config: AppConfig
        do { config = try AppConfig(info: info) } catch { fatalError("Info.plist: \(error)") }
        #if DEBUG
        let options = LaunchOptions(arguments: arguments, environment: ProcessInfo.processInfo.environment)
        do { config = try config.using(server: options.server) } catch { fatalError("-RCServer: use \"local\" or \"dev\"") }
        #else
        let options = LaunchOptions()
        #endif
        let parts = Composition.parts(config: config, options: options, push: push)
        push.start(api: parts.services.api, session: parts.services.session, config: config)
        let app = AppModel(config: config, options: options, parts: parts, push: push)
        #if DEBUG
        current = app
        #endif
        return app
    }

    // MARK: Root

    var rootInputs: RootInputs {
        RootInputs(
            session: services.session.state, me: services.session.me, loadFailed: services.session.loadError != nil,
            planDeclinedBy: services.prefs.device.planDeclinedBy, updateRequired: services.system.updateRequired != nil
                || services.realtime.status == .upgradeRequired,
            closedForMaintenance: (services.system.notice?.closesApp ?? false) && services.session.me?.user.role != .admin)
    }

    func updateRoot() { navigator.setRoot(RootScreen(rootInputs)) }

    // MARK: Front and back

    /// The app came to the front.
    func becameActive() async {
        await push.becameActive()
        await parts.data?.becameActive()
    }

    /// The app leaves: what waits on this device goes out, with the time the system gives for it.
    func wentToBackground() {
        guard let data = parts.data else { return }
        let application = UIApplication.shared
        var id = UIBackgroundTaskIdentifier.invalid
        func end() {
            guard id != .invalid else { return }
            application.endBackgroundTask(id)
            id = .invalid
        }
        id = application.beginBackgroundTask(withName: "send") { end() }
        Task {
            await data.sendWaiting()
            end()
        }
    }

    #if DEBUG
    /// The running app, for tests inside it.
    static private(set) weak var current: AppModel?

    /// Signs in with a one-time ticket (LiveCheckTests). False in fixture mode.
    func signIn(ticket: String) async throws -> Bool {
        guard let signIn = parts.signIn else { return false }
        try await signIn(ticket)
        return true
    }
    #endif

    // MARK: Links and pushes

    /// A universal link or one of the app's own schemes.
    func open(_ url: URL) { navigator.open(url: url) }

    /// The tapped notification's path. One that this build cannot open leads home.
    func openPush(path: String) {
        if !navigator.open(link: path) { navigator.open(.home) }
    }

    /// No banner over a live game, and none for the screen that is already open.
    func showsBanner(for path: String) -> Bool { !navigator.isShowingGame && !navigator.isShowing(link: path) }

    /// Something happened elsewhere. In a game a message has no button, and then it does not stay for one either.
    func show(_ notice: UserNotice) {
        let kind: RCToast.Kind =
            switch notice.kind {
            case .info: .info
            case .success: .success
            case .achievement: .achievement
            }
        let action = navigator.isShowingGame ? nil : notice.action
        toasts.show(
            RCToast(
                notice.text, kind: kind, action: action.map { action in .init(action.title) { [navigator] in navigator.open(action.route) } },
                id: notice.id, seconds: action == nil ? nil : notice.seconds))
    }

    /// Somebody signed in or out.
    func viewerChanged(_ ref: String?) async {
        // Not when the first person of this launch arrives: a message may be there already.
        if let viewer, viewer != ref { toasts.dismissAll() }
        viewer = ref
        services.analytics.identify(ref)
        await push.viewerChanged()
    }
}
