import Foundation
import Observation
import RCChess
import RCData

/// One arena while its lobby, its live screen or the strip above a tournament game is open (port of
/// apps/web/features/tournaments/useTournamentRoom.ts). The screen loads the data over HTTP, puts it here, and loads again
/// what `onReload` names; the room keeps it up to date.
@MainActor @Observable
public final class ArenaRoom {
    public enum Mode: Hashable, Sendable {
        /// The lobby and the live arena.
        case arena
        /// The strip above a tournament game: the standings and the end only.
        case strip
    }

    public enum Reload: Hashable, Sendable {
        case snapshot, me
        /// From the first page, at least at this version.
        case standings(minVersion: Int?)
    }

    public enum Outcome: Hashable, Sendable {
        /// The match card's time is over.
        case open(gameRef: String)
        /// To the results: at once, or two seconds later for somebody who is in a game.
        case ended(isInGame: Bool)
        /// Back to the list. "not_enough_players", "admin", "stale".
        case cancelled(reason: String)
    }

    public let slug: String
    public let mode: Mode

    /// Set by the screen.
    public var snapshot: TournamentSnapshot?
    public var me: MyTournament? {
        didSet {
            if let ref = me?.currentGameRef, me?.state == .inGame { store.apply(.inGame(ref: ref, isReport: true), to: slug) }
        }
    }
    public var standings: ArenaStandings?
    /// The lobby's list, sorted by seed.
    public var participants: [TournamentParticipant]?

    /// The board everybody watches. Before the room answers, the snapshot's.
    public var topBoard: TournamentSnapshot.TopBoard? { knowsTopBoard ? liveTopBoard : snapshot?.topBoardHint }
    /// Users who just joined, with the server time.
    public private(set) var justJoined: [String: Milliseconds] = [:]
    /// The start was moved to this time, because too few players were there.
    public private(set) var delayedTo: Milliseconds?

    /// The person's search and game in this arena.
    public var entry: ArenaEntry { store.entry(slug) }
    /// The server's clock.
    public var now: Milliseconds { socket.serverClock.milliseconds }

    /// Set both before `attach()`.
    @ObservationIgnored public var onReload: (Reload) -> Void = { _ in }
    @ObservationIgnored public var onOutcome: (Outcome) -> Void = { _ in }

    @ObservationIgnored private let socket: any RealtimeSocket
    @ObservationIgnored private let store: ArenaStore
    @ObservationIgnored private let myRef: String?
    @ObservationIgnored private let random: () -> Double
    private var knowsTopBoard = false
    private var liveTopBoard: TournamentSnapshot.TopBoard?
    @ObservationIgnored private var hold: RealtimeHold?
    @ObservationIgnored private var subscriptions: [RealtimeSubscription] = []
    @ObservationIgnored private var openTimer: RealtimeTimer?
    @ObservationIgnored private var reloadTimer: RealtimeTimer?
    @ObservationIgnored private var isAway = false
    @ObservationIgnored private var opened: String?
    @ObservationIgnored private var isCancelled = false

    /// Everybody's phones ask for the new standings at once after a restart of the server: spread them.
    static let reloadSpread = 2_000.0
    /// "JUST JOINED" stays this long.
    public static let justJoinedShown: Milliseconds = 6_000

    /// `myRef`: `me.user.ref`, nil when signed out.
    public init(_ slug: String, mode: Mode = .arena, myRef: String?, realtime: any RealtimeProtocol, random: @escaping () -> Double = { .random(in: 0..<1) }) {
        self.slug = slug
        self.mode = mode
        self.myRef = myRef
        self.random = random
        socket = realtime.socket
        store = socket.arenas
    }

    // MARK: The screen's life

    /// Call it when the screen is there, and `detach()` when another screen covers it or it goes.
    public func attach() {
        guard hold == nil else { return }
        hold = socket.hold(.lobby)
        subscriptions = [
            socket.on(mode == .arena ? Self.arenaEvents : Self.stripEvents) { [weak self] event in
                guard let self, event.payload["slug"]?.stringValue == slug else { return }
                received(event.name, event.payload)
            }
        ]
        if mode == .arena {
            subscriptions.append(socket.screens.opened(.arena, slug))
            subscriptions.append(socket.onLifecycle { [weak self] in self?.lifecycle($0) })
        }
        subscriptions.append(
            socket.room(
                join: { [weak self] in self?.watch() },
                leave: { [socket, slug] in socket.send("tournament:unwatch", ["slug": .string(slug)]) }))
        planOpening()
    }

    public func detach() {
        openTimer?.cancel()
        reloadTimer?.cancel()
        for s in subscriptions.reversed() { s.cancel() }
        subscriptions = []
        hold?.release()
        hold = nil
    }

    // MARK: Buttons

    /// "Find Match"
    @discardableResult public func find() async -> ArenaStore.FindOutcome { await store.find(slug) }
    public func cancel() { store.cancel(slug) }
    /// "Go to Game", "Return to Game"
    public func openGame() {
        guard let ref = entry.gameRef else { return }
        openTimer?.cancel()
        opened = ref
        store.opened(ref, in: slug)
        onOutcome(.open(gameRef: ref))
    }

    // MARK: The room

    private func watch() {
        socket.pingClock()
        Task {
            guard let ack = try? await socket.command("tournament:watch", ["slug": .string(slug)]), hold != nil else { return }
            guard case .ok(let body) = ack else {
                // The arena was cancelled or finished while the screen loaded: the snapshot knows where to go.
                if case .refused(let e) = ack, e.code == .notFound { onReload(.snapshot) }
                return
            }
            setTopBoard(body["topBoard"])
            setLiveCount(body)
            let mine = body["me"]?.objectValue.map { me in
                ArenaEntry.Mine(searchingSince: me["searching"]?["since"]?.intValue, gameRef: me["inGameRef"]?.stringValue)
            }
            let stopped = entry.banner == .left
            store.watched(mine, slug: slug)
            planOpening()
            // The pairing was made just before the search was taken back in the background.
            if stopped, let ref = mine?.gameRef, opened != ref { openGame() }
            guard let version = body["standingsVersion"]?.intValue, let standings, standings.version != version else { return }
            reloadStandings(version)
        }
    }

    /// Everybody comes back at once after a restart, so each waits a moment of its own.
    private func reloadStandings(_ version: Int) {
        reloadTimer?.cancel()
        reloadTimer = socket.time.after(Milliseconds(random() * Self.reloadSpread)) { [weak self] in
            self?.onReload(.standings(minVersion: version))
        }
    }

    static let stripEvents: Set<String> = ["tournament:standings_delta", "tournament:ending_soon", "tournament:ended"]
    static let arenaEvents = stripEvents.union([
        "tournament:player_joined", "tournament:player_left", "tournament:started", "tournament:updated", "tournament:top_board",
        "tournament:game_started", "tournament:game_ended", "tournament:cancelled", "tournament:paired",
    ])

    private func received(_ name: String, _ p: JSONValue) {
        switch name {
        case "tournament:standings_delta": standingsChanged(p)
        case "tournament:ending_soon":
            if let endsAt = p["endsAt"]?.intValue { snapshot?.tournament.card.endsAt = Date(milliseconds: endsAt) }
        case "tournament:ended":
            onReload(.snapshot)
            if mode == .arena { onOutcome(.ended(isInGame: entry.state == .inGame)) }
        case "tournament:player_joined": joined(p)
        case "tournament:player_left": left(p)
        case "tournament:started":
            onReload(.snapshot)
            onReload(.me)
        case "tournament:updated":
            if p["delayed"]?.boolValue == true, let start = p["startsAt"]?.intValue { delayedTo = start }
            onReload(.snapshot)
        case "tournament:top_board":
            setTopBoard(p)
            setLiveCount(p)
        case "tournament:game_started":
            setLiveCount(p)
            if let myRef, let ref = p["gameRef"]?.stringValue, [p["whiteRef"]?.stringValue, p["blackRef"]?.stringValue].contains(myRef) {
                store.apply(.inGame(ref: ref, isReport: true), to: slug)
            }
        case "tournament:game_ended":
            setLiveCount(p)
            guard let ref = p["gameRef"]?.stringValue, entry.gameRef == ref else { return }
            store.ended(ref, in: slug)
            onReload(.me)
        case "tournament:cancelled":
            // Somebody who searched gets it twice.
            guard !isCancelled else { return }
            isCancelled = true
            onOutcome(.cancelled(reason: p["reason"]?.stringValue ?? "admin"))
        // The store heard it first.
        case "tournament:paired": planOpening()
        default: break
        }
    }

    private func setTopBoard(_ value: JSONValue?) {
        knowsTopBoard = true
        liveTopBoard = try? value?.decode(TournamentSnapshot.TopBoard.self)
    }

    private func setLiveCount(_ p: JSONValue) {
        if let count = p["liveCount"]?.intValue { snapshot?.tournament.card.liveGames = count }
    }

    // MARK: Standings and players

    private func standingsChanged(_ p: JSONValue) {
        guard let version = p["version"]?.intValue, let of = p["of"]?.intValue, let rows = try? p["rows"]?.decode([StandingRow].self) else { return }
        let outcome = standings?.apply(version: version, total: of, changed: rows)
        if case .gap(let version)? = outcome { onReload(.standings(minVersion: version)) }
        guard outcome != .ignored, var mine = me, let row = mine.row else { return }
        mine.of = of
        if let own = rows.first(where: { $0.player.ref == myRef && myRef != nil }) {
            mine.row = own
        } else {
            mine.row?.rank = ArenaStandings.shifted(row.rank, of: myRef, by: rows)
        }
        me = mine
    }

    /// A new player takes a seed by rating, so everybody from that seed on moves down one.
    private func joined(_ p: JSONValue) {
        guard let seed = p["seed"]?.intValue, let count = p["count"]?.intValue, let ref = p["player"]?["ref"]?.stringValue else { return }
        let at = p["at"]?.intValue ?? now
        justJoined[ref] = at
        setCount(count)
        if var list = participants, !list.contains(where: { $0.player.ref == ref }) {
            for i in list.indices where list[i].seed >= seed { list[i].seed += 1 }
            let row: JSONValue = [
                "player": p["player"] ?? .null, "seed": .int(Int64(seed)), "tags": [],
                "joinedAt": .string(Date(milliseconds: at).ISO8601Format()),
            ]
            // Beyond the loaded part of a long list the next page brings the row.
            if list.count + 1 >= count || seed <= list.count, let new = try? row.decode(TournamentParticipant.self) {
                list.append(new)
                list.sort { $0.seed < $1.seed }
            }
            participants = list
            if ref != myRef { shiftSeed(from: seed, by: 1) }
        }
        // Somebody who enters a running arena has a row in the standings.
        if standings != nil { onReload(.standings(minVersion: nil)) }
    }

    private func left(_ p: JSONValue) {
        guard let ref = p["playerRef"]?.stringValue, let count = p["count"]?.intValue else { return }
        justJoined[ref] = nil
        setCount(count)
        if var list = participants, let i = list.firstIndex(where: { $0.player.ref == ref }) {
            let seed = list.remove(at: i).seed
            for k in list.indices where list[k].seed > seed { list[k].seed -= 1 }
            participants = list
            if ref != myRef { shiftSeed(from: seed + 1, by: -1) }
        }
        if standings != nil { onReload(.standings(minVersion: nil)) }
    }

    private func setCount(_ count: Int) {
        snapshot?.tournament.card.players = count
        me?.of = count
        standings?.total = count
    }

    private func shiftSeed(from first: Int, by step: Int) {
        if let seed = me?.seed, seed >= first { me?.seed = seed + step }
    }

    // MARK: The match card

    private func planOpening() {
        openTimer?.cancel()
        guard mode == .arena, hold != nil, !isAway, entry.state == .matched, let at = entry.opensAt else { return }
        openTimer = socket.time.after(max(0, at - now)) { [weak self] in
            guard let self, entry.state == .matched, entry.opensAt == at else { return }
            openGame()
        }
    }

    private func lifecycle(_ event: RealtimeLifecycleEvent) {
        switch event {
        case .background:
            isAway = true
            openTimer?.cancel()
        case .foreground:
            isAway = false
            planOpening()
        case .suspending, .signOut: break
        }
    }
}

extension Date {
    init(milliseconds: Milliseconds) { self.init(timeIntervalSince1970: Double(milliseconds) / 1000) }
}
