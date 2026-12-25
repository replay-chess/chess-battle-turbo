import Foundation
import Observation

/// The real session: Clerk says whether somebody is signed in, `GET /api/me` says who it is and what they may use.
@MainActor @Observable
public final class SessionStore: SessionStoreProtocol {
    public private(set) var state = SessionState.restoring
    public private(set) var me: Me?
    public private(set) var loadError: APIError?

    /// How old `me` may be when the app comes back to the front.
    public static let freshFor = Duration.seconds(300)
    static let finishLimit = Duration.seconds(3)

    @ObservationIgnored private let api: APIClient
    @ObservationIgnored private let auth: any AuthProviding
    @ObservationIgnored private var parts: [any PersonBound]
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let clock = ContinuousClock()
    @ObservationIgnored private var beforeSignOut: [@MainActor () async -> Void] = []
    @ObservationIgnored private var afterSignOut: [@MainActor () async -> Void] = []
    @ObservationIgnored private var tasks: [Task<Void, Never>] = []
    @ObservationIgnored private var refreshing: Task<Result<Void, APIError>, Never>?
    @ObservationIgnored private var refreshedAt: ContinuousClock.Instant?
    /// Grows when the session starts or ends: an answer that was asked for before belongs to nobody.
    @ObservationIgnored private var epoch = 0
    @ObservationIgnored private var isEnding = false
    /// Somebody signed in while the last session was still being ended.
    @ObservationIgnored private var isAwaited = false

    private enum Key {
        static let installed = "rc.installed"
        /// The Clerk id whose session could not be ended on the server.
        static let signedOutUser = "rc.signedOutUser"
    }

    /// `parts` are told about each person in this order.
    public init(api: APIClient, auth: any AuthProviding, parts: [any PersonBound], defaults: UserDefaults = .standard) {
        self.api = api
        self.auth = auth
        self.parts = parts
        self.defaults = defaults
    }

    /// One more part that wants to know who is there, told after the others. Before `start()`.
    public func add(_ part: any PersonBound) { parts.append(part) }

    /// Something to do at sign-out while the session still works (forget this device's notifications), or after it.
    public func onSignOut(before: (@MainActor () async -> Void)? = nil, after: (@MainActor () async -> Void)? = nil) {
        if let before { beforeSignOut.append(before) }
        if let after { afterSignOut.append(after) }
    }

    /// Restores the session. Call it once at launch.
    public func start() {
        guard tasks.isEmpty else { return }
        let signals = api.signals.stream()
        tasks = [
            Task { [weak self, auth] in
                var isFirst = true
                for await isSignedIn in auth.signedInStates() {
                    guard let self else { return }
                    if isFirst, isSignedIn, await self.dropsRestoredSession() { continue }
                    isFirst = false
                    if isSignedIn { await self.begin() } else { await self.lost() }
                }
            },
            Task { [weak self] in
                for await signal in signals { await self?.react(to: signal) }
            },
        ]
    }

    /// A session that must not come back: the keychain outlives a deleted app, and a sign-out without a connection leaves
    /// the session on the server.
    private func dropsRestoredSession() async -> Bool {
        let user = await auth.userID()
        let isOldInstall = !defaults.bool(forKey: Key.installed)
        let wasSignedOut = user != nil && defaults.string(forKey: Key.signedOutUser) == user
        defaults.set(true, forKey: Key.installed)
        guard isOldInstall || wasSignedOut else { return false }
        if state == .restoring { state = .signedOut }
        api.personLeaves()
        await endSession(of: user)
        return true
    }

    /// Ends the session at Clerk. Without a connection it is tried again until it works or somebody signs in; until then
    /// a mark on the disk keeps the session from coming back at the next launch.
    private func endSession(of user: String?) async {
        defaults.set(user, forKey: Key.signedOutUser)
        guard await !endsSession() else { return }
        Task { [weak self] in
            for wait in [5, 15] + Array(repeating: 60, count: 60) {
                try? await Task.sleep(for: .seconds(wait))
                // Not the session of somebody who is just coming in.
                guard let self, self.state == .signedOut, await self.auth.userID() == user, await !self.endsSession() else { return }
            }
        }
    }

    private func endsSession() async -> Bool {
        guard (try? await auth.signOut()) != nil else { return false }
        defaults.removeObject(forKey: Key.signedOutUser)
        return true
    }

    private func begin() async {
        defaults.set(true, forKey: Key.installed)
        defaults.removeObject(forKey: Key.signedOutUser)
        guard !isEnding else {
            isAwaited = true
            return
        }
        guard state != .signedIn else { return }
        epoch += 1
        let now = epoch
        api.personArrives()
        if let stored = await api.cached(.me()), now == epoch { await show(stored.value, now) }
        guard now == epoch else { return }
        loadError = nil
        state = .signedIn
        // Not awaited: the next change of the session must not wait for the network.
        Task { try? await refresh() }
    }

    /// The session ended without the button: it expired, or it was ended on another device. Unsent answers stay on the
    /// disk for the next sign-in of the same person.
    private func lost() async {
        defaults.set(true, forKey: Key.installed)
        guard !isEnding else { return }
        guard state == .signedIn else {
            state = .signedOut
            return
        }
        await leave()
        await run(afterSignOut)
        await api.forgetPeople()
    }

    /// From here on nobody is signed in, and nothing that the person asked for counts.
    private func leave() async {
        epoch += 1
        api.personLeaves()
        refreshing = nil
        refreshedAt = nil
        for part in parts { await part.personChanged(nil) }
        me = nil
        loadError = nil
        state = .signedOut
    }

    /// `started`: the epoch in which it was asked for. The parts take their time, and the person may leave meanwhile.
    private func show(_ next: Me, _ started: Int) async {
        if next.user.ref != me?.user.ref {
            for part in parts where started == epoch { await part.personChanged(next.user.ref) }
        }
        if started == epoch { me = next }
    }

    // MARK: me

    public func refresh() async throws(APIError) {
        if let refreshing { return try await refreshing.value.get() }
        guard state == .signedIn else { throw APIError(code: .unauthorized) }
        let started = epoch
        let task = Task {
            // Over before anybody sees the result: "Try Again" must ask again.
            defer { if started == epoch { refreshing = nil } }
            return await load(started)
        }
        refreshing = task
        try await task.value.get()
    }

    private func load(_ started: Int) async -> Result<Void, APIError> {
        do {
            let answer = try await api.value(.me())
            guard started == epoch else { return .failure(APIError(code: .cancelled)) }
            await show(answer, started)
            guard started == epoch else { return .failure(APIError(code: .cancelled)) }
            loadError = nil
            refreshedAt = clock.now
            return .success(())
        } catch {
            guard started == epoch else { return .failure(APIError(code: .cancelled)) }
            if error.code == .unauthorized, error.status == 401 {
                // Clerk has a session, but the account is closed: end it here instead of asking for ever.
                await end(sendsFirst: false)
            } else if me == nil {
                loadError = error
            }
            return .failure(error)
        }
    }

    public func refreshIfStale() async {
        guard state == .signedIn else { return }
        if let refreshedAt, clock.now - refreshedAt < Self.freshFor { return }
        try? await refresh()
    }

    public func update(_ change: @MainActor (inout Me) -> Void) {
        guard var next = me else { return }
        change(&next)
        me = next
    }

    private func react(to signal: APIClient.Signal) async {
        guard state == .signedIn, refreshing == nil else { return }
        switch signal {
        case .paymentRequired where me?.entitlement.member == false:
            // Known already: a screen of a non-member asked on purpose.
            if let refreshedAt, clock.now - refreshedAt < .seconds(30) { return }
            try? await refresh()
        case .paymentRequired, .unauthorized: try? await refresh()
        case .upgradeRequired, .maintenance: break
        }
    }

    // MARK: Sign-out

    public func signOut() async { await end(sendsFirst: true) }

    /// Every step runs, also when an earlier one fails (docs/native/analysis/02 §10.1).
    private func end(sendsFirst: Bool) async {
        guard state == .signedIn, !isEnding else { return }
        isEnding = true
        let ref = me?.user.ref
        let user = await auth.userID()
        if sendsFirst {
            await run(beforeSignOut, stopsLate: false)
            for part in parts { await limited { await part.finish() } }
        }
        await leave()
        await run(afterSignOut)
        if let ref { for part in parts { await part.forget(ref) } }
        await api.forgetPeople()
        await endSession(of: user)
        isEnding = false
        guard isAwaited else { return }
        isAwaited = false
        if await auth.userID() != nil { await begin() }
    }

    private func run(_ steps: [@MainActor () async -> Void], stopsLate: Bool = true) async {
        for step in steps { await limited(step, stopsLate: stopsLate) }
    }

    /// Goes on after three seconds. `stopsLate` false: the step itself may still finish. That is for a request that is on
    /// its way with this person's token, such as the one that takes this phone off the list for notifications. A part that
    /// sends one thing after the other has to stop, because the next one could go out for the next person.
    private func limited(_ step: @escaping @MainActor () async -> Void, stopsLate: Bool = true) async {
        let (done, tell) = AsyncStream<Void>.makeStream()
        let work = Task {
            await step()
            tell.finish()
        }
        let timer = Task {
            try? await clock.sleep(for: Self.finishLimit)
            tell.finish()
        }
        for await _ in done {}
        timer.cancel()
        if stopsLate { work.cancel() }
    }
}
