import Foundation
import RCChess
import RCData
import RCRealtime

/// What an arena is doing at a moment. The server names a phase, and time goes on after its answer, so the phase is worked
/// out again here (ports of `packages/domain/src/tournaments/{phase,slot}.ts` and `apps/web/features/tournaments/derive.ts`).
enum ArenaRules {
    /// "Starting soon": this long before the start.
    static let startingSoon: TimeInterval = 600
    /// Late entries end this long before the arena does.
    static let lateEntryClosesBefore: TimeInterval = 600
}

extension TournamentCard {
    func phase(at now: Date) -> TournamentPhase {
        switch phase {
        case .upcoming, .lobby: now >= lobbyOpensAt ? .lobby : .upcoming
        case .live, .finishing: endsAt.map { now >= $0 } == true ? .finishing : .live
        case .finished, .cancelled, .unknown: phase
        }
    }

    func joinState(at now: Date) -> TournamentInvite.JoinState {
        let phase = phase(at: now)
        if phase == .cancelled { return .cancelled }
        if let cap, players >= cap { return .full }
        switch phase {
        case .finishing, .finished: return .closed
        case .live: return isLateEntryOpen(at: now) ? .lateEntry : .closed
        default: return startsAt.timeIntervalSince(now) < ArenaRules.startingSoon ? .startingSoon : .open
        }
    }

    var lateEntryEnds: Date? { lateJoinUntil ?? endsAt?.addingTimeInterval(-ArenaRules.lateEntryClosesBefore) }
    private func isLateEntryOpen(at now: Date) -> Bool { lateEntryEnds.map { now < $0 } ?? true }

    /// The list it stands in, nil for a cancelled one.
    func tab(at now: Date) -> TournamentListTab? {
        switch phase(at: now) {
        case .live, .finishing: .live
        case .upcoming, .lobby: .upcoming
        case .finished: .finished
        case .cancelled, .unknown: nil
        }
    }

    /// When it changes its phase next.
    func nextChange(after now: Date) -> Date? {
        let times: [Date?] = switch phase(at: now) {
        case .upcoming: [lobbyOpensAt, startsAt]
        case .lobby: [startsAt]
        case .live: [endsAt]
        default: []
        }
        return times.compactMap { $0 }.filter { $0 > now }.min()
    }
}

extension TournamentInvite.JoinState {
    var isOpen: Bool { [.open, .startingSoon, .lateEntry].contains(self) }
}

extension TournamentSnapshot.Detail {
    /// The position of the games that begin now: the arena's time is divided evenly between its positions.
    func position(at now: Date) -> TournamentPosition? {
        guard !positions.isEmpty else { return nil }
        let start = startedAt ?? card.startsAt
        let length = (card.endsAt ?? start.addingTimeInterval(Double(card.durationMinutes) * 60)).timeIntervalSince(start)
        guard length > 0 else { return positions[0] }
        let slot = Int((now.timeIntervalSince(start) * Double(positions.count) / length).rounded(.down))
        return positions[min(max(slot, 0), positions.count - 1)]
    }
}

/// A row of the list: an arena, and whether the person takes part.
struct ArenaRow: Identifiable, Hashable {
    var card: TournamentCard
    var isMine: Bool
    var id: String { card.slug }

    /// The arenas of a tab with the person's marks. Their arenas by invitation, which no list has, come in at their time.
    static func merged(_ cards: [TournamentCard], mine: [MyTournaments.Item], tab: TournamentListTab, now: Date) -> [ArenaRow] {
        let joined = Set(mine.map(\.slug)), listed = Set(cards.map(\.slug))
        var rows = cards.map { ArenaRow(card: $0, isMine: joined.contains($0.slug)) }
        let unlisted = mine.compactMap(\.card).filter { !listed.contains($0.slug) && $0.tab(at: now) == tab }
        guard !unlisted.isEmpty else { return rows }
        rows += unlisted.map { ArenaRow(card: $0, isMine: true) }
        return rows.sorted {
            tab == .finished
                ? $0.card.finishedAt ?? $0.card.startsAt > $1.card.finishedAt ?? $1.card.startsAt : $0.card.startsAt < $1.card.startsAt
        }
    }
}

/// What somebody typed or pasted into "Join With an Invite Link": a code, or any link to an arena.
enum InviteText {
    static func route(_ text: String, router: LinkRouter) -> AppRoute? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        let link = text.contains("/") ? (text.contains("://") || text.hasPrefix("/") ? text : "https://" + text) : "/join-tournament/" + text
        guard case .route(let route) = router.target(link) else { return nil }
        switch route {
        case .tournament, .tournamentJoin, .tournamentInvite, .tournamentResults: return route
        default: return nil
        }
    }

    /// `/join-tournament/{code}?i=…`: the code that opens the reads of an arena by invitation.
    static func code(in inviteURL: String?) -> String? {
        guard let path = inviteURL.flatMap(URLComponents.init(string:))?.path, path.contains("/join-tournament/") else { return nil }
        return path.split(separator: "/").last.map(String.init)
    }
}

extension Date {
    var milliseconds: Milliseconds { Milliseconds((timeIntervalSince1970 * 1000).rounded()) }
    init(serverTime: Milliseconds) { self.init(timeIntervalSince1970: Double(serverTime) / 1000) }
}
