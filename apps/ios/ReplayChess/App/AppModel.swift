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
    let connectivity: Connectivity
    let notificationAsk: NotificationAsk
    private let defaults: UserDefaults
    /// The session ended by itself; the sheet above the sign-in screen says so.
    private(set) var ended: EndedSession?
    /// Whose place waits for them to sign in again.
    @ObservationIgnored private var returning: EndedSession?
    /// Banners the person closed. Until the app starts again.
    private var closedBanners: Set<String> = []
    /// The version whose banner the person closed, on this device.
    private var closedVersion: String?
    /// The notice of planned work that the person went past, to what works without the server.
    private var passedNotice: String?
    /// Names the place that this run keeps.
    let placeKey = UUID().uuidString
    /// The key of the last run, until the place is used.
    @ObservationIgnored private var lastPlaceKey: String?

    /// Whose messages are on the screen.
    private var viewer: String?

    private static let closedVersionKey = "update.closed"

    convenience init(config: AppConfig, options: LaunchOptions, services: AppServices, push: PushCenter = PushCenter()) {
        self.init(config: config, options: options, parts: AppParts(services: services), push: push)
    }

    init(config: AppConfig, options: LaunchOptions, parts: AppParts, push: PushCenter, defaults: UserDefaults = .standard) {
        self.config = config
        self.options = options
        self.parts = parts
        services = parts.services
        self.push = push
        navigator = AppNavigator(router: LinkRouter(config: config), analytics: services.analytics)
        events = UserEvents(services)
        connectivity = Connectivity(watches: !options.usesFixtures, isOffline: options.fixtures == "offline")
        self.defaults = defaults
        notificationAsk = NotificationAsk(defaults: defaults)
        closedVersion = options.usesFixtures ? nil : defaults.string(forKey: Self.closedVersionKey)
        RCFonts.register()
        navigator.mayPresent = { [weak self] in self?.mayPresent($0) ?? true }
        events?.onNotice = { [weak self] in self?.show($0) }
        events?.start()
        #if DEBUG
        DebugMoment.reconnect(connectivity)
        DebugMoment.challenge(self)
        if let link = options.route, RCGallery.Target(route: link) == nil {
            if let route = AppRoute(debugName: link) { navigator.open(route) } else { open(path: link) }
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

    /// Nothing covers a game that is being played.
    var rootInputs: RootInputs {
        let inGame = navigator.isShowingGame
        return RootInputs(
            session: services.session.state, me: services.session.me, loadFailed: services.session.loadError != nil,
            planDeclinedBy: services.prefs.device.planDeclinedBy,
            updateRequired: !inGame && (services.system.updateRequired != nil || services.realtime.status == .upgradeRequired),
            closedForMaintenance: !inGame && isClosed && services.session.me?.user.role != .admin
                && services.system.notice?.id != passedNotice)
    }

    /// At the start: what the system kept of the last run. It keeps `placeKey` for the next one.
    func start(after key: String?) { lastPlaceKey = key }

    /// Whenever `rootInputs` change.
    func updateRoot() {
        let next = RootScreen(rootInputs)
        if next == .signedOut, navigator.root.isPerson, services.session.endedElsewhere {
            returning = EndedSession(ref: lastPerson, route: navigator.placeToReturn)
            ended = returning
        }
        if let ref = services.session.me?.user.ref { lastPerson = ref }
        if next == .main {
            ended = nil
            if let returning, returning.ref == services.session.me?.user.ref, let route = returning.route { navigator.wait(for: route) }
            returning = nil
            if let lastPlaceKey { restore(lastPlaceKey) }
            lastPlaceKey = nil
        }
        navigator.setRoot(next)
    }

    @ObservationIgnored private var lastPerson: String?

    /// "Sign In Again" and "Use a Different Account": the sign-in screen is below the sheet.
    func closeEndedSession(keepsPlace: Bool) {
        ended = nil
        if !keepsPlace { returning = nil }
    }

    // MARK: Planned work, versions

    private var isClosed: Bool { services.system.notice?.closesApp ?? false }

    var noticeBanner: NoticeBanner? {
        guard let banner = NoticeText.banner(services.system.notice, now: services.clock.now), !closedBanners.contains(banner.key) else { return nil }
        return banner
    }

    func dismiss(_ banner: NoticeBanner) { closedBanners.insert(banner.key) }

    /// A newer version in the store, until the person closes the line about it.
    var newVersion: (name: String, url: URL)? {
        guard let update = services.system.updateAvailable, let name = update.minVersion, name != closedVersion, let url = update.storeURL
        else { return nil }
        return (name, url)
    }

    func dismissNewVersion() {
        closedVersion = newVersion?.name
        if !options.usesFixtures { defaults.set(closedVersion, forKey: Self.closedVersionKey) }
    }

    /// Bot games and what is stored work while the server is closed; the person must be known on this device.
    var canUseOffline: Bool { services.session.me != nil && services.session.state == .signedIn }

    /// Past the maintenance screen, to `route`. The banner stays.
    func useOffline(_ route: AppRoute) {
        passedNotice = services.system.notice?.id
        updateRoot()
        navigator.open(route)
    }

    // MARK: The place

    /// Keeps where the person is, for a start after the system ended the app in the background. The system has the key to it
    /// (`RootView`) and throws that away when the person closes the app by hand: then the app starts at Home.
    func savePlace() {
        guard navigator.root == .main, let ref = services.session.me?.user.ref else { return }
        try? services.files.write(navigator.place(id: placeKey, now: services.clock.now), AppPlace.file, of: ref)
    }

    private func restore(_ key: String) {
        guard let ref = services.session.me?.user.ref, let place = services.files.read(AppPlace.self, AppPlace.file, of: ref),
            place.id == key, place.isFresh(services.clock.now)
        else { return }
        navigator.restore(place)
    }

    // MARK: Notifications

    private func mayPresent(_ route: AppRoute) -> Bool {
        guard case .notificationPrompt(let entry) = route else { return true }
        guard navigator.root == .main, notificationAsk.allows(entry, permission: services.push.permission, now: services.clock.now) else { return false }
        notificationAsk.shown(entry)
        return true
    }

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

    /// A universal link or one of the app's own schemes. One that leads nowhere says so.
    func open(_ url: URL) {
        if !navigator.open(url: url) { navigator.open(.notFound(path: url.path())) }
    }

    /// The same for a path.
    func open(path: String) {
        if !navigator.open(link: path) { navigator.open(.notFound(path: path)) }
    }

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
