import Foundation
import Observation
import RCChess
import RCData

/// The person's own room for as long as they are signed in: it keeps the socket open, tells the app what happened
/// elsewhere, keeps the membership and the badges of `me` up to date (docs/native/analysis/03 §19), and tells the
/// connection when the app leaves and comes back. The app keeps one from launch on:
///
///     events = UserEvents(services)
///     events?.onNotice = { notice in toasts.show(…) }
///     events?.start()
///
/// Screens that show more (a review, an import, the bank) read `services.realtime.events(…)` themselves, and load again
/// at `RealtimeEvent.resync`.
@MainActor
public final class UserEvents {
    /// Shows a message. In the background messages wait until the person is back.
    public var onNotice: (UserNotice) -> Void = { _ in }

    private let connection: RealtimeConnection
    private let session: any SessionStoreProtocol
    private let system: (any SystemStatusProtocol)?
    private let random: () -> Double

    private var hold: RealtimeHold?
    private var subscriptions: [RealtimeSubscription] = []
    private var isStarted = false
    private var person: String?
    private var isAway = false
    private var waiting: [UserNotice] = []
    /// Ids of messages that were shown.
    private var told: Set<String> = []

    #if os(iOS)
    private var appLifecycle: RealtimeAppLifecycle?
    #endif

    /// Everybody hears of planned work in the same moment: spread the requests.
    private static let noticeSpread = 3_000.0

    public init(
        _ connection: RealtimeConnection, session: any SessionStoreProtocol, system: (any SystemStatusProtocol)? = nil,
        random: @escaping () -> Double = { .random(in: 0..<1) }
    ) {
        self.connection = connection
        self.session = session
        self.system = system
        self.random = random
    }

    /// Nil when the app has no connection (previews).
    public convenience init?(_ services: AppServices) {
        guard let connection = services.realtime as? RealtimeConnection else { return nil }
        self.init(connection, session: services.session, system: services.system)
    }

    /// Follows the session from now on. Call it once, at launch.
    public func start() {
        guard !isStarted else { return }
        isStarted = true
        _ = connection.arenas
        #if os(iOS)
        appLifecycle = RealtimeAppLifecycle(connection)
        #endif
        subscriptions = [
            connection.on(UserNotice.events) { [weak self] in self?.noticed($0) },
            connection.on(Self.stateEvents) { [weak self] in self?.received($0) },
            connection.onLifecycle { [weak self] in self?.lifecycle($0) },
        ]
        followSession()
    }

    // MARK: The session

    private func followSession() {
        let person = withObservationTracking {
            session.state == .signedIn ? session.me?.user.ref ?? "" : nil
        } onChange: { [weak self] in
            Task { @MainActor in self?.followSession() }
        }
        sessionChanged(person)
    }

    /// `next`: the person's ref, empty while it is not loaded, nil when signed out.
    private func sessionChanged(_ next: String?) {
        guard next != person else { return }
        // Another person without a sign-out in between: nothing of the first one may stay.
        let isOther = !(person ?? "").isEmpty && !(next ?? "").isEmpty
        person = next
        if next == nil || isOther {
            connection.setSignedIn(false)
            hold?.release()
            hold = nil
            waiting = []
            told = []
        }
        guard next != nil else { return }
        connection.setSignedIn(true)
        if hold == nil { hold = connection.hold(.user) }
    }

    // MARK: Messages

    private func noticed(_ event: RealtimeEvent) {
        guard let notice = UserNotice(event, screens: connection.screens), told.insert(notice.id).inserted else { return }
        if isAway { waiting.append(notice) } else { onNotice(notice) }
    }

    private func lifecycle(_ event: RealtimeLifecycleEvent) {
        switch event {
        case .background: isAway = true
        case .foreground:
            isAway = false
            let notices = waiting
            waiting = []
            notices.forEach(onNotice)
        case .suspending, .signOut: break
        }
    }

    // MARK: What `me` holds

    private static let stateEvents: Set<String> = [
        "entitlement:changed", "bank:due_changed", "mistakes:added", "analysis:done", "analysis:batch", "weakness:ready", "system:notice",
        RealtimeEvent.resync,
    ]

    private func received(_ event: RealtimeEvent) {
        let p = event.payload
        switch event.name {
        case "entitlement:changed":
            guard let entitlement = try? p["entitlement"]?.decode(Entitlement.self) else { return }
            session.update { $0.entitlement = entitlement }
            // The token says until when the person may play online.
            if entitlement.entitled { Task { await connection.refreshToken() } }
        case "weakness:ready":
            if p["bumped"]?.boolValue == true { setBadges { $0.weaknessReady = true } }
        case "system:notice": refreshNotice()
        case RealtimeEvent.resync:
            refreshNotice()
            Task { try? await session.refresh() }
        default:
            // Every event that changes the bank carries the new number.
            if let due = p["bankDue"]?.intValue { setBadges { $0.bankDue = due } }
        }
    }

    private func setBadges(_ change: (inout MeBadges) -> Void) {
        guard var badges = session.me?.badges else { return }
        change(&badges)
        badges.trainDot = badges.bankDue > 0 || badges.weaknessReady == true
        guard badges != session.me?.badges else { return }
        session.update { $0.badges = badges }
    }

    private func refreshNotice() {
        guard let system else { return }
        connection.time.after(Milliseconds(random() * Self.noticeSpread)) { Task { await system.refresh() } }
    }
}
