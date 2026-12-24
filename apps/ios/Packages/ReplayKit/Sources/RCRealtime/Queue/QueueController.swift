import Foundation
import Observation
import RCChess
import RCData

/// One search for an opponent on the socket (port of apps/web/features/play/queue/useQueue.ts, and docs/native/analysis/10
/// §4.6 for the background). The queue screen makes one, calls `start()` when it appears and `stop()` when it goes.
@MainActor @Observable
public final class QueueController {
    public enum Outcome: Hashable, Sendable {
        /// Replace the queue screen with this game.
        case open(gameRef: String)
        /// The search was cancelled: back to the Play hub with the same choices.
        case cancelled
        /// No membership: the paywall with the reason "expired".
        case paywall
    }

    public let request: QueueRequest
    public private(set) var model = QueueModel()

    /// Set it before `start()`.
    @ObservationIgnored public var onOutcome: (Outcome) -> Void = { _ in }

    @ObservationIgnored private let socket: any RealtimeSocket
    @ObservationIgnored private let liveGame: () async -> String?
    @ObservationIgnored private var hold: RealtimeHold?
    @ObservationIgnored private var subscriptions: [RealtimeSubscription] = []
    @ObservationIgnored private var joinTimer: RealtimeTimer?
    @ObservationIgnored private var connectTimer: RealtimeTimer?
    @ObservationIgnored private var openTimer: RealtimeTimer?
    @ObservationIgnored private var lastJoinAt: Milliseconds?
    @ObservationIgnored private var joins = 0
    @ObservationIgnored private var hasNewToken = false
    /// The game this screen opened: the timer and the button open it once.
    @ObservationIgnored private var opened: String?
    /// In the background a search stands still.
    @ObservationIgnored private var isAway = false
    @ObservationIgnored private var cameBack = false

    enum Timing {
        /// The server accepts one `queue:join` in two seconds.
        static let joinSpacing: Milliseconds = 2_000
        static let silentRetryMost: Milliseconds = 2_000
        static let connectGiveUp: Milliseconds = 10_000
        static let leaveWait: Milliseconds = 2_000
        static let readyShown: Milliseconds = 1_000
        static let drainRetry: Milliseconds = 3_000
        /// The connection outlives the screen after a match, so the game finds it open.
        static let matchHold: Milliseconds = 5_000
        /// The server continues a search that began this long ago at most.
        static let sinceMost: Milliseconds = 70_000
    }

    /// `liveGame` tells the game the person is in, if any: a match can be made just before the app is suspended.
    public init(_ request: QueueRequest, realtime: any RealtimeProtocol, liveGame: @escaping () async -> String?) {
        self.request = request
        socket = realtime.socket
        self.liveGame = liveGame
    }

    public convenience init(_ request: QueueRequest, realtime: any RealtimeProtocol, api: any APIClientProtocol) {
        self.init(request, realtime: realtime) { try? await api.value(.playHub()).liveGame?.ref }
    }

    private var now: Milliseconds { socket.time.nowMs }

    // MARK: Times the screen shows

    /// "Searching · 0:07"
    public var elapsed: Milliseconds { model.elapsed(at: now) }
    /// Until the match starts.
    public var remaining: Milliseconds { model.match?.remaining(at: now) ?? 0 }
    /// Until the opponent just played may be paired again. Nil when no such wait runs.
    public var heldFor: Milliseconds? {
        guard let held = model.held, let joined = model.joined else { return nil }
        return max(0, held.until - (now + joined.offset))
    }
    /// Until a moment of the device, such as `retryAt` of a failure.
    public func left(until deviceTime: Milliseconds) -> Milliseconds { max(0, deviceTime - now) }

    // MARK: The screen's life

    public func start() {
        guard hold == nil else { return }
        hold = socket.hold(.queue)
        socket.screens.queue = self
        subscriptions = [
            socket.on([
                "queue:status", "queue:held", "queue:matched", "queue:timeout", "queue:moved", "server:restarting", "game:error",
            ]) { [weak self] in self?.received($0) },
            socket.onStatus { [weak self] in self?.connectionChanged($0) },
            socket.onLifecycle { [weak self] in self?.lifecycle($0) },
        ]
        subscriptions.append(socket.room(join: { [weak self] in self?.join() }, leave: {}))
        connectionChanged(socket.status)
    }

    /// Leaves the queue, unless a match was made.
    public func stop() {
        guard let hold else { return }
        for t in [joinTimer, connectTimer, openTimer] { t?.cancel() }
        for s in subscriptions.reversed() { s.cancel() }
        subscriptions = []
        self.hold = nil
        if socket.screens.queue === self { socket.screens.queue = nil }
        guard model.state == .matched else {
            socket.send("queue:leave", [:])
            return hold.release()
        }
        socket.time.after(Timing.matchHold) { hold.release() }
    }

    // MARK: Buttons

    public func cancel() { apply(.cancel) }
    /// Try Again, or "Search Here Instead".
    public func retry() { apply(.retry) }
    /// "Play Against Bot": the screen creates the game now, and calls `botFailed` when that does not work.
    public func playBot() { apply(.botStart) }
    /// `retryAfter`: the server's wait of a 429.
    public func botFailed(retryAfter: Duration? = nil) { apply(.botFailed(retryAt: retryAfter.map { now + $0.milliseconds })) }
    /// "Go to the Board", before the countdown ends.
    public func openGame() {
        guard let ref = model.match?.match.gameRef, opened != ref else { return }
        opened = ref
        openTimer?.cancel()
        onOutcome(.open(gameRef: ref))
    }

    // MARK: Joining

    private func join() {
        guard hold != nil, !isAway, socket.status == .live, model.state.isSearch else { return }
        joinTimer?.cancel()
        joinTimer = nil
        if let lastJoinAt, now < lastJoinAt + Timing.joinSpacing { return join(after: lastJoinAt + Timing.joinSpacing - now) }
        joins += 1
        let mine = joins
        let sentAt = now
        lastJoinAt = sentAt
        Task {
            let answer: Result<Ack, RealtimeError>
            do throws(RealtimeError) {
                answer = .success(try await socket.command("queue:join", request.payload(since: model.since)))
            } catch {
                answer = .failure(error)
            }
            // A newer join answers instead.
            guard mine == joins, hold != nil, !isAway else { return }
            switch answer {
            case .failure(let error):
                // Without a connection the next one runs this again.
                if socket.status == .live, error == .timedOut { apply(.unanswered) }
            case .success(.ok(let body)):
                guard let ticket = try? body.decode(QueueTicket.self) else {
                    return apply(.refused(.internal, retryAfterMs: nil, gameRef: nil, now: now))
                }
                cameBack = false
                apply(.joined(ticket, now: now, sentAt: sentAt))
            case .success(.refused(let e)):
                await refused(e)
            }
        }
    }

    private func join(after delay: Milliseconds) {
        joinTimer?.cancel()
        joinTimer = socket.time.after(delay) { [weak self] in self?.join() }
    }

    private func refused(_ e: AckError) async {
        let gameRef = e.body["gameRef"]?.stringValue
        switch e.code {
        case .rateLimited where (e.retryAfterMs ?? 0) <= Timing.silentRetryMost:
            // The limit of the command itself, not the one for aborted games.
            join(after: max(250, e.retryAfterMs ?? Timing.joinSpacing))
            return
        case .notAllowed where !hasNewToken:
            // The token is older than the right to play online.
            hasNewToken = true
            if await socket.refreshToken() { return join(after: 0) }
        case .draining:
            apply(.restarting)
            return join(after: Timing.drainRetry)
        case .alreadyInGame where cameBack:
            // The match was made while the app was away.
            if let gameRef { return open(gameRef) }
        default: break
        }
        apply(.refused(e.code, retryAfterMs: e.retryAfterMs, gameRef: gameRef, now: now))
    }

    private func open(_ ref: String) {
        guard opened != ref else { return }
        opened = ref
        onOutcome(.open(gameRef: ref))
    }

    // MARK: Events

    private func received(_ event: RealtimeEvent) {
        let p = event.payload
        switch event.name {
        case "queue:status":
            guard let range = p["range"].flatMap({ try? $0.decode(QueueRange.self) }) else { return }
            apply(.status(range, merged: p["merged"]?.boolValue ?? false))
        case "queue:held":
            guard let until = p["until"]?.intValue else { return }
            apply(.held(until: until, now: now))
        case "queue:matched":
            guard let match = try? p.decode(QueueMatch.self) else { return }
            apply(.matched(match, now: now))
        case "queue:timeout": apply(.timeout(searched: p["searchedMs"]?.intValue ?? 0))
        case "queue:moved": apply(.moved)
        case "server:restarting": apply(.restarting)
        case "game:error":
            switch p["code"]?.stringValue {
            // The matchmaker could not create the game.
            case "internal": apply(.creationFailed)
            // A game of this person began somewhere else.
            case "already_in_game":
                apply(.refused(.alreadyInGame, retryAfterMs: nil, gameRef: p["ref"]?.stringValue, now: now))
            default: break
            }
        default: break
        }
    }

    private func connectionChanged(_ status: RealtimeStatus) {
        if status == .offline { apply(.offline) } else if status != .idle { apply(.online) }
        armConnectTimer()
    }

    private func armConnectTimer() {
        connectTimer?.cancel()
        connectTimer = nil
        guard model.state == .initializing, socket.status != .live, !isAway else { return }
        connectTimer = socket.time.after(Timing.connectGiveUp) { [weak self] in self?.apply(.connectFailed) }
    }

    /// Nobody can start a game while the app is away, so the search stops at once and goes on afterwards.
    private func lifecycle(_ event: RealtimeLifecycleEvent) {
        switch event {
        case .background:
            guard model.state.isSearch || model.state == .offline else { return }
            isAway = true
            joins += 1
            joinTimer?.cancel()
            connectTimer?.cancel()
            socket.send("queue:leave", [:])
        case .foreground:
            guard isAway else { return }
            isAway = false
            cameBack = true
            guard model.state.isSearch || model.state == .offline else { return }
            if let since = model.since, let joined = model.joined, now + joined.offset - since > Timing.sinceMost {
                apply(.stopped)
                Task { if let ref = await liveGame(), hold != nil { open(ref) } }
            } else {
                join()
                armConnectTimer()
            }
        case .signOut: stop()
        case .suspending: break
        }
    }

    // MARK: The machine

    private func apply(_ event: QueueModel.Event) {
        let before = model
        model.apply(event)
        if model.attempt != before.attempt { join() }
        guard model.state != before.state else { return }
        armConnectTimer()
        switch model.state {
        case .cancelling: leave()
        case .matched:
            guard let match = model.match else { return }
            openTimer = socket.time.after(match.remaining(at: now) + Timing.readyShown) { [weak self] in self?.openGame() }
        case .error where model.failure?.kind == .paywall: onOutcome(.paywall)
        default: break
        }
    }

    private func leave() {
        Task {
            _ = try? await socket.command("queue:leave", [:], timeout: .milliseconds(Timing.leaveWait))
            // A match can still come in between: then the game has to be played.
            if hold != nil, model.state == .cancelling { onOutcome(.cancelled) }
        }
    }
}
