#if DEBUG
import Foundation
import Observation

/// Four people as plain values, for tests that need a `Me` and no server. Fixture mode itself reads
/// `packages/native-fixtures`.
public enum FixtureViewer: String, CaseIterable, Sendable {
    /// knightowl_88, a member with a linked Chess.com account.
    case member
    /// Signed in, never had a membership, the trial is on offer.
    case nonmember
    /// Signed in, still in onboarding.
    case onboarding
    case signedout

    public init(scenario: String) {
        let name = scenario.lowercased().filter { $0 != "-" }
        self =
            if name.hasPrefix("signedout") || name.hasPrefix("guest") { .signedout }
            else if name.hasPrefix("onboarding") { .onboarding }
            else if name.hasPrefix("nonmember") || name.hasPrefix("lapsed") { .nonmember }
            else { .member }
    }

    /// Nil when signed out.
    public var me: Me? {
        switch self {
        case .signedout: nil
        case .member:
            Me(
                user: Self.user(onboarded: true),
                entitlement: Entitlement(
                    state: .member, member: true, entitled: true, planKey: .yearly, interval: .year, priceCents: 5000,
                    status: .active, currentPeriodEnd: Date(rcISO: "2027-10-30T09:00:00Z"),
                    trial: TrialState(active: false, used: true, eligible: false), hasBillingPortal: true),
                flags: Self.flags, buildId: "fixtures",
                onboarding: OnboardingState(
                    step: .done, done: true, ratingBand: .r800to1200, ratingBandSource: "chesscom:blitz", initialRating: 1184,
                    goals: [.stopBlundering, .studyLegends], dailyMinutes: 10, onboardedAt: Date(rcISO: "2026-10-30T09:00:00Z")),
                accounts: [MeAccount(provider: .chesscom, username: "knightowl_88", status: .linked, lastSyncAt: Date(rcISO: "2026-12-24T17:50:00Z"))],
                badges: MeBadges(bankDue: 4, trainDot: true, weaknessReady: true))
        case .nonmember:
            Me(
                user: Self.user(onboarded: true), entitlement: Self.free, flags: Self.flags, buildId: "fixtures",
                onboarding: OnboardingState(step: .plan, done: false), accounts: [], badges: MeBadges(bankDue: 0, trainDot: false))
        case .onboarding:
            Me(
                user: Self.user(onboarded: false), entitlement: Self.free, flags: Self.flags, buildId: "fixtures",
                onboarding: OnboardingState(step: .welcome, done: false), accounts: [])
        }
    }

    private static func user(onboarded: Bool) -> MeUser {
        MeUser(
            ref: "cfixtureknightowl88000000", code: "KN1GHT88", name: "knightowl_88", email: "knightowl_88@example.com",
            onboarded: onboarded, ratingLabel: onboarded ? "Blitz 1184" : nil, timeZone: "Europe/London")
    }

    private static let free = Entitlement(
        state: .none, member: false, entitled: false, trial: TrialState(active: false, used: false, eligible: true))

    /// Every feature is on.
    private static let flags = Dictionary(uniqueKeysWithValues: [
        "home", "coach", "review-v3", "learn-v3", "train-v3", "import-v3", "account-v3", "tournaments-v3", "weakness", "play-v3",
        "online-legend-pool",
    ].map { ($0, true) })
}

/// A session that never asks a server.
@MainActor @Observable
public final class FixtureSession: SessionStoreProtocol {
    public private(set) var me: Me?
    public var state: SessionState { me == nil ? .signedOut : .signedIn }
    public var loadError: APIError? { nil }

    public init(_ viewer: FixtureViewer) { me = viewer.me }

    public func refresh() async throws(APIError) {}
    public func update(_ change: @MainActor (inout Me) -> Void) {
        guard var next = me else { return }
        change(&next)
        me = next
    }
    public func signOut() async { me = nil }
}

/// The parts of fixture mode: the real stores above recorded answers, in a folder of their own that starts empty.
@MainActor
public final class FixtureData {
    public let layer: DataLayer
    public let transport: FixtureTransport
    public let auth: FixtureAuth
    private let isOffline: Bool

    /// - Parameter scenario: a scenario of `packages/native-fixtures`, one of its short names, or "offline": the
    ///   `member-default` answers were read once, and now there is no connection.
    public init(_ scenario: String, config: AppConfig = .placeholder, speed: Double = 1) throws {
        isOffline = scenario == "offline"
        transport = try FixtureTransport(scenario: isOffline ? "member-default" : scenario, speed: speed)
        auth = FixtureAuth(transport.person)
        let name = "rc-fixtures-\(UUID().uuidString)"
        let folder = URL.temporaryDirectory.appending(path: name, directoryHint: .isDirectory)
        let defaults = UserDefaults(suiteName: name)!
        defaults.set(true, forKey: "rc.installed")
        let now = transport.now
        layer = DataLayer(
            config: config, auth: auth, transport: transport, cacheFolder: folder.appending(path: "api"),
            files: UserFiles(root: folder.appending(path: "people")), defaults: defaults, now: { now })
        layer.prefs.updateDevice { device in
            // Answered, so that the question does not lie over every screenshot; `asksConsent` brings it back.
            device.consent = DevicePreferences.Consent(analytics: false, replay: false, decidedAt: now)
            if transport.person.planSkipped == true, let ref = transport.person.userRef { device.planDeclinedBy = [ref] }
        }
    }

    public func start() {
        guard isOffline else { return layer.start(watchesNetwork: false) }
        Task {
            await readEverything()
            transport.setOffline(true)
            layer.start(watchesNetwork: false)
        }
    }

    /// Starts and waits until the session is there: for tests and snapshots.
    public func started() async {
        start()
        while layer.session.state == .restoring || (layer.session.state == .signedIn && layer.session.me == nil && layer.session.loadError == nil) {
            try? await Task.sleep(for: .milliseconds(5))
        }
    }

    /// What a person who used the app yesterday has on the device.
    private func readEverything() async {
        let api = layer.api
        _ = try? await api.send(.me())
        _ = try? await api.send(.preferences())
        _ = try? await api.send(.home())
        _ = try? await api.send(.badges())
        _ = try? await api.send(.trainToday())
        _ = try? await api.send(.bank())
        _ = try? await api.send(.weakness())
        _ = try? await api.send(.myGames())
        _ = try? await api.send(.playHub())
        _ = try? await api.send(.accounts())
        _ = try? await api.send(.lessons())
        _ = try? await api.send(.legends())
        _ = try? await api.send(.myProfileOverview())
        _ = try? await api.send(.help())
        // It was yesterday.
        await api.markStale(["/api/"])
    }
}

/// Notifications of fixture mode: never asked yet, and the person says yes. Neither the system nor a server hears of it.
@MainActor @Observable
public final class FixturePush: PushProtocol {
    public private(set) var permission = PushPermission.notDetermined
    public private(set) var isRegistered = false
    /// Today at 19:00 in London.
    public var nextReminderAt: Date? { isRegistered ? FrozenClock.fixtures.now.addingTimeInterval(1800) : nil }
    private let answer: PushPermission

    /// `answer`: what the person says to the system's question.
    public init(answer: PushPermission = .allowed) { self.answer = answer }

    public func enable() async -> PushPermission {
        (permission, isRegistered) = (answer, answer == .allowed)
        return permission
    }
    public func disable() async { isRegistered = false }
    public func detach() async { isRegistered = false }
}

extension AppServices {
    /// The services of fixture mode, without a network. A scenario that does not exist is a mistake in the launch
    /// arguments and stops the app.
    public static func fixtures(
        _ scenario: String, config: AppConfig = .placeholder, engine: any EngineProtocol = UnavailableEngine(),
        realtime: (any RealtimeProtocol)? = nil, sounds: (any SoundPlaying)? = nil, haptics: (any HapticsPlaying)? = nil,
        push: (any PushProtocol)? = nil, asksConsent: Bool = false
    ) -> AppServices {
        let data: FixtureData
        do { data = try FixtureData(scenario, config: config) } catch { fatalError("-RCFixtures \(scenario): \(error)") }
        if asksConsent { data.layer.prefs.updateDevice { $0.consent = nil } }
        defer { data.start() }
        return AppServices(
            data, config: config, engine: engine, realtime: realtime, sounds: sounds, haptics: haptics, push: push)
    }

    /// Fixture mode for a test or a snapshot: the session, the person and the preferences are there when it returns.
    public static func loadedFixtures(_ scenario: String, config: AppConfig = .placeholder) async throws -> AppServices {
        let data = try FixtureData(scenario, config: config, speed: 1000)
        await data.started()
        return AppServices(data, config: config)
    }

    public convenience init(
        _ data: FixtureData, config: AppConfig = .placeholder, engine: any EngineProtocol = UnavailableEngine(),
        realtime: (any RealtimeProtocol)? = nil, sounds: (any SoundPlaying)? = nil, haptics: (any HapticsPlaying)? = nil,
        push: (any PushProtocol)? = nil
    ) {
        let layer = data.layer
        self.init(
            config: config, api: layer.api, session: layer.session, prefs: layer.prefs, realtime: realtime, engine: engine,
            sounds: sounds, haptics: haptics, outbox: layer.outbox, writes: layer.writes, clock: FrozenClock(data.transport.now),
            push: push, system: layer.system, files: layer.files)
    }
}
#endif
