import Foundation
import Observation
import RCChess
import RCData

/// The person's searches and games in arenas (apps/web/features/tournaments/{arenaStore,useTournamentRoom}.ts). There is
/// one in the app, `services.realtime.arenas`: a search that began on the arena's screen or after a game goes on on every
/// other screen. In the background it ends (docs/native/analysis/10 §8.8).
@MainActor @Observable
public final class ArenaStore {
    private var entries: [String: ArenaEntry] = [:]

    @ObservationIgnored private unowned let socket: any RealtimeSocket
    @ObservationIgnored private var hold: RealtimeHold?
    @ObservationIgnored private var subscriptions: [RealtimeSubscription] = []
    @ObservationIgnored private var wasLive = false

    init(socket: any RealtimeSocket) {
        self.socket = socket
        subscriptions = [
            socket.on(["tournament:paired", "tournament:search_ended", "tournament:cancelled"]) { [weak self] in self?.received($0) },
            socket.onLifecycle { [weak self] in self?.lifecycle($0) },
            socket.onStatus { [weak self] in self?.connectionChanged($0) },
        ]
    }

    public func entry(_ slug: String) -> ArenaEntry { entries[slug] ?? ArenaEntry() }
    /// The arena in which a search runs.
    public var searching: String? { entries.first { $0.value.state == .searching }?.key }

    /// The server's clock: `since` and `opensAt` are on it.
    public var now: Milliseconds { socket.serverClock.milliseconds }

    public enum FindOutcome: Hashable, Sendable {
        case searching
        /// `reason` with `not_member`: "trial_available", "trial_used", "expired". `gameRef` with `already_in_game`.
        case refused(AckCode, reason: String?, gameRef: String?, retryAfterMs: Milliseconds?)
        case notConnected
    }

    /// "Find Match". The card shows the search at once; the answer confirms it or takes it back.
    @discardableResult
    public func find(_ slug: String) async -> FindOutcome {
        apply(.find(now: now), to: slug)
        return await send(slug, again: false)
    }

    public func cancel(_ slug: String) {
        guard entry(slug).state == .searching else { return }
        apply(.cancel, to: slug)
        socket.send("tournament:cancel_search", ["slug": .string(slug)])
    }

    /// The person goes to the game: its screen opens now.
    public func opened(_ gameRef: String, in slug: String) { apply(.inGame(ref: gameRef, isReport: false), to: slug) }
    /// The game is over: its screen knows first.
    public func ended(_ gameRef: String, in slug: String) {
        if entry(slug).gameRef == gameRef { apply(.gameEnded, to: slug) }
    }
    public func dismissBanner(_ slug: String) { apply(.dismissBanner, to: slug) }

    // MARK: Inside

    func apply(_ event: ArenaEntry.Event, to slug: String) {
        var next = entry(slug)
        next.apply(event)
        guard next != entry(slug) else { return }
        entries[slug] = next
        if searching == nil {
            hold?.release()
            hold = nil
        } else if hold == nil {
            hold = socket.hold(.arenaSearch)
        }
    }

    /// The answer to `tournament:watch`.
    func watched(_ mine: ArenaEntry.Mine?, slug: String) {
        let isForgotten = entry(slug).isForgotten(by: mine)
        apply(.watched(mine), to: slug)
        if isForgotten { Task { await send(slug, again: true) } }
    }

    @discardableResult
    private func send(_ slug: String, again: Bool) async -> FindOutcome {
        do throws(RealtimeError) {
            switch try await socket.command("tournament:find_match", ["slug": .string(slug)]) {
            case .ok(let body):
                apply(.found(since: body["since"]?.intValue ?? now, keepsSince: again), to: slug)
                return .searching
            case .refused(let e):
                apply(.findFailed, to: slug)
                return .refused(
                    e.code, reason: e.body["reason"]?.stringValue, gameRef: e.body["gameRef"]?.stringValue, retryAfterMs: e.retryAfterMs)
            }
        } catch {
            // Sent again and lost again: the next connection does it.
            if !again { apply(.findFailed, to: slug) }
            return .notConnected
        }
    }

    private func received(_ event: RealtimeEvent) {
        let p = event.payload
        guard let slug = p["slug"]?.stringValue else { return }
        if event.name != "tournament:paired" {
            // Of "cancelled" and "maintenance" other messages tell.
            return apply(.searchEnded(p["reason"]?.stringValue.flatMap(ArenaEntry.Banner.init)), to: slug)
        }
        guard let ref = p["gameRef"]?.stringValue, let side = p["color"]?.stringValue.flatMap(Side.init(rawValue:)),
            let opponent = try? p["opponent"]?.decode(TournamentPerson.self)
        else { return }
        apply(
            .paired(gameRef: ref, side: side, opponent: opponent, positionLabel: p["positionLabel"]?.stringValue ?? "", at: p["at"]?.intValue ?? now),
            to: slug)
    }

    private func lifecycle(_ event: RealtimeLifecycleEvent) {
        switch event {
        case .background:
            // A game that starts now would wait for a person who does not see it.
            for (slug, entry) in entries where entry.state == .searching {
                socket.send("tournament:cancel_search", ["slug": .string(slug)])
                apply(.searchEnded(.left), to: slug)
            }
        case .signOut:
            hold?.release()
            hold = nil
            entries = [:]
        case .suspending, .foreground: break
        }
    }

    /// After a reconnect the arena's screen asks the server what it knows. Without that screen the search is just sent
    /// again: the server keeps the time of one it still has.
    private func connectionChanged(_ status: RealtimeStatus) {
        guard status == .live else { return }
        defer { wasLive = true }
        guard wasLive, let slug = searching, !entry(slug).isPending, !socket.screens.shows(.arena, slug) else { return }
        Task { await send(slug, again: true) }
    }
}
