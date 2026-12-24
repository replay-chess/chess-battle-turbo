import Foundation
import Observation
import RCChess
import RCData

/// A live game on the socket (docs/native/analysis/03 §12.7; port of the web's useGameSocket.ts): joins the room again
/// after every reconnect, sends the commands the reducer asks for, repairs gaps with `game:sync`, keeps the server's clock.
///
///     let detail = try await api.value(.game(ref) as APIRequest<GameDetail<GameState>>)
///     let live = LiveGameController(detail.snapshot.state, pairCapped: detail.pairCapped, realtime: services.realtime) {
///         try await api.value(.game(ref) as APIRequest<GameDetail<GameState>>).snapshot.state
///     }
///     live.attach()    // onAppear
///     live.detach()    // onDisappear
@MainActor @Observable
public final class LiveGameController: GameController {
    /// The screen shows this instead of the game.
    public enum JoinProblem: Hashable, Sendable {
        /// "This game doesn’t exist or is no longer available."
        case notFound
        /// Watching needs a membership.
        case notMember
    }

    /// What happens once and is not part of the game's state.
    public enum Outcome: Hashable, Sendable {
        /// The rematch begins: replace this screen with that game.
        case open(ref: String)
        /// The game ended while it was open: the lists of games are out of date.
        case ended
        /// `report` has new ratings: "me" and the home screen are out of date.
        case ratingsChanged
    }

    public let ref: String
    public private(set) var game: ClientGame
    /// `game:result`: ratings, arena points, the review's place in the queue. Nil until it arrives.
    public private(set) var report: GameResultReport?
    public private(set) var joinProblem: JoinProblem?

    /// Set it before `attach()`.
    @ObservationIgnored public var onOutcome: (Outcome) -> Void = { _ in }

    @ObservationIgnored private let socket: any RealtimeSocket
    @ObservationIgnored private let loadSnapshot: () async throws -> GameState
    @ObservationIgnored private var hold: RealtimeHold?
    @ObservationIgnored private var subscriptions: [RealtimeSubscription] = []
    @ObservationIgnored private var pingTimer: RealtimeTimer?
    @ObservationIgnored private var isInBackground = false
    @ObservationIgnored private var isSyncing = false
    @ObservationIgnored private var endedTold: Bool
    @ObservationIgnored private var pairCapNote: Bool
    /// One round per connection. A `joined` game says nothing about the last reconnect: a restarted server holds joins until
    /// its games are back, and a player whose join was lost would keep the old state for good.
    @ObservationIgnored private var round = 0
    @ObservationIgnored private var joinedRound = 0

    /// Rematches that were accepted on this device: the new game does not tell the one who pressed Accept.
    private static var acceptedRematches: Set<String> = []

    /// `snapshot` loads the game over HTTP: the second step of "Reload Game".
    public init(
        _ state: GameState, pairCapped: Bool = false, realtime: any RealtimeProtocol,
        snapshot: @escaping () async throws -> GameState
    ) {
        ref = state.ref
        socket = realtime.socket
        loadSnapshot = snapshot
        endedTold = state.phase == .ended
        pairCapNote = pairCapped
        let now = socket.time.nowMs
        socket.serverClock.seed(serverNow: state.serverNow, sentAt: now, receivedAt: now)
        game = ClientGame(state, connection: socket.status, now: now, acceptedRematch: Self.acceptedRematches.contains(state.ref))
    }

    public var serverNow: Milliseconds { socket.serverClock.milliseconds }
    private var now: Milliseconds { socket.time.nowMs }
    private var isAttached: Bool { hold != nil }

    // MARK: The room

    /// Opens the connection and joins the game. Twice is harmless.
    public func attach() {
        guard !isAttached else { return }
        joinProblem = nil
        hold = socket.hold(.game)
        subscriptions = [
            socket.screens.opened(.game, ref),
            socket.on(GameEvent.names) { [weak self] in self?.received($0) },
            socket.onStatus { [weak self] in self?.reduce(.connection($0)) },
            socket.onLifecycle { [weak self] event in
                guard let self else { return }
                switch event {
                case .background, .suspending: isInBackground = true
                case .foreground: isInBackground = false
                case .signOut: detach()
                }
            },
        ]
        if let slug = game.state.tournament?.slug, game.isPlayingNow { socket.arenas.opened(ref, in: slug) }
        reduce(.connection(socket.status))
        subscriptions.append(socket.room(
            join: { [weak self] in self?.startRound() },
            leave: { [socket, ref] in socket.send("game:leave", ["ref": .string(ref)]) }))
        ping(after: GameTiming.clockPingEvery)
    }

    /// Leaves the room and lets the connection go.
    public func detach() {
        guard isAttached else { return }
        pingTimer?.cancel()
        for s in subscriptions.reversed() { s.cancel() }
        subscriptions = []
        hold?.release()
        hold = nil
    }

    private func startRound() {
        round += 1
        // The first sample of the clock comes with the join, not ten seconds later.
        if game.state.isTimed { socket.pingClock() }
        join(round)
    }

    private func join(_ mine: Int) {
        Task {
            guard isAttached, mine == round, joinedRound != mine else { return }
            let sentAt = now
            let spectator = game.state.mySide == nil
            let ack: Ack? = spectator
                ? try? await socket.command("spectate:join", ["ref": .string(ref)], timeout: GameTiming.joinTimeout)
                : try? await socket.command(
                    "game:join", ["ref": .string(ref), "lastSeq": .int(Int64(game.state.seq))], timeout: GameTiming.joinTimeout)
            guard isAttached, mine == round, joinedRound != mine else { return }
            switch ack {
            case .ok(let body):
                if let state = body["state"].flatMap({ try? $0.decode(GameState.self) }) {
                    joinedRound = mine
                    socket.serverClock.seed(serverNow: state.serverNow, sentAt: sentAt, receivedAt: now)
                    reduce(.replace(state, .join))
                    notePairCap()
                    return
                }
                reduce(.syncFailed)
            case .refused(let e) where e.code == .notFound || e.code == .forbidden:
                joinProblem = .notFound
                return
            case .refused(let e) where e.code == .notMember:
                joinProblem = .notMember
                return
            case .refused(let e):
                if e.code == .draining { reduce(.toast(.draining)) }
                reduce(.syncFailed)
            case nil:
                // The connection broke: the next one starts its own round.
                guard socket.status == .live else { return }
                reduce(.syncFailed)
            }
            joinLater(mine)
        }
    }

    private func joinLater(_ mine: Int) {
        socket.time.after(GameTiming.joinRetry.milliseconds) { [weak self] in
            guard let self, isAttached, mine == round, joinedRound != mine, !game.serverError, socket.status == .live else { return }
            join(mine)
        }
    }

    private func notePairCap() {
        guard pairCapNote else { return }
        pairCapNote = false
        if game.state.phase != .ended { reduce(.toast(.pairCap)) }
    }

    private func received(_ event: RealtimeEvent) {
        // A restart is about every game; anything else names its game.
        if event.name != "server:restarting", event.payload["ref"]?.stringValue != ref { return }
        guard let typed = GameEvent(name: event.name, payload: event.payload) else { return }
        reduce(.event(typed))
        if case .result(_, let r) = typed {
            let isNew = r.ratings != nil && r.ratings != report?.ratings
            report = r
            if isNew { onOutcome(.ratingsChanged) }
        }
    }

    private func ping(after delay: Duration) {
        pingTimer = socket.time.after(delay.milliseconds) { [weak self] in
            guard let self else { return }
            if !isInBackground, socket.status == .live, game.state.isTimed { socket.pingClock() }
            ping(after: delay)
        }
    }

    // MARK: The reducer

    private func reduce(_ action: GameAction) {
        for effect in game.reduce(action, now: now) {
            switch effect {
            case .send(.move, let payload): sendMove(payload, retries: GameTiming.moveRateRetries)
            case .send(let command, let payload): send(command, payload)
            case .sync: Task { await sync() }
            case .open(let ref, let accepted):
                if accepted { Self.acceptedRematches.insert(ref) }
                onOutcome(.open(ref: ref))
            }
        }
        if !endedTold, game.state.phase == .ended, game.sawEnd {
            endedTold = true
            if let slug = game.state.tournament?.slug { socket.arenas.ended(ref, in: slug) }
            onOutcome(.ended)
        }
    }

    private func send(_ command: GameCommand, _ payload: JSONValue) {
        Task {
            // An answer that got lost counts as "internal": the optimistic change goes back and a snapshot decides.
            let ack = try? await socket.command(command.rawValue, payload)
            reduce(.ack(command, ack ?? .refused(.internal)))
        }
    }

    /// A move the server refused for its rate goes out again as soon as the server allows it, while it still waits. Taking it
    /// back without a word would lose moves in fast play.
    private func sendMove(_ payload: JSONValue, retries: Int) {
        let id = payload["clientMoveId"]?.stringValue ?? ""
        Task {
            guard let ack = try? await socket.command(GameCommand.move.rawValue, payload) else {
                return reduce(.moveTimeout(clientMoveId: id))
            }
            guard case .refused(let e) = ack, e.code == .rateLimited, retries > 0, game.pending?.clientMoveId == id else {
                return reduce(.moveAck(clientMoveId: id, ack))
            }
            let wait = min(GameTiming.moveRetryMax, max(0, e.retryAfterMs ?? GameTiming.moveRetryMax))
            sendMoveAgain(payload, id: id, retries: retries - 1, after: wait, refusal: ack)
        }
    }

    private func sendMoveAgain(_ payload: JSONValue, id: String, retries: Int, after wait: Milliseconds, refusal: Ack) {
        socket.time.after(wait) { [weak self] in
            guard let self else { return }
            if game.pending?.clientMoveId == id, socket.status == .live {
                sendMove(payload, retries: retries)
            } else {
                reduce(.moveAck(clientMoveId: id, refusal))
            }
        }
    }

    /// The one way back to the server's truth. False when it did not work.
    @discardableResult
    private func sync() async -> Bool {
        // Without a connection the next join is the sync. Counting it as failed would end games of people with a bad network.
        guard !isSyncing, socket.status == .live else { return false }
        isSyncing = true
        defer { isSyncing = false }
        let sentAt = now
        guard case .ok(let body)? = try? await socket.command(GameCommand.sync.rawValue, ["ref": .string(ref)]),
            let state = body["state"].flatMap({ try? $0.decode(GameState.self) })
        else {
            if socket.status == .live { reduce(.syncFailed) }
            return false
        }
        socket.serverClock.seed(serverNow: state.serverNow, sentAt: sentAt, receivedAt: now)
        reduce(.replace(state, .sync))
        return true
    }

    // MARK: GameController

    public func act(_ action: GameAction) { reduce(action) }
    public func move(_ uci: String) { reduce(.move(uci: uci, clientMoveId: ClientMoveID.next(), serverNow: serverNow)) }
    public func premove(_ uci: String?) { reduce(uci.map { .premove(uci: $0) } ?? .clearPremove(byUser: true)) }
    public func ready() { reduce(.ready) }
    public func abort() { reduce(.abort) }
    public func resign() { reduce(.confirmResign) }
    public func offerDraw() { reduce(.offerDraw) }
    public func answerDraw(accept: Bool) { reduce(.answerDraw(accept: accept)) }
    public func offerRematch() { reduce(.offerRematch(serverNow: serverNow)) }
    public func answerRematch(accept: Bool) { reduce(.answerRematch(accept: accept)) }
    public func cancelRematch() { reduce(.cancelRematch) }

    public func reload() async {
        if await sync() { return }
        socket.reconnect()
        guard let state = try? await loadSnapshot() else { return }
        let sentAt = now
        socket.serverClock.seed(serverNow: state.serverNow, sentAt: sentAt, receivedAt: sentAt)
        game = ClientGame(state, connection: socket.status, now: sentAt, acceptedRematch: game.acceptedRematch)
        if isAttached, socket.status == .live { startRound() }
    }
}
