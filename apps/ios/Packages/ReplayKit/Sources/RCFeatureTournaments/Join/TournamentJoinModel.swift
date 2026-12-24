import Foundation
import Observation
import RCChess
import RCData

/// The card behind an invitation: what the arena is, and one button (docs/native/analysis/10 §8.3).
@MainActor @Observable
final class TournamentJoinModel {
    enum Entry: Hashable {
        /// `/join-tournament/{code}`
        case invite(code: String)
        /// `/t/{slug}/join`
        case arena(slug: String, code: String?)
    }

    enum Phase: Hashable {
        case loading
        case failed(APIError)
        case missing
        case ready
    }

    enum State: Hashable {
        case open, startingSoon, lateEntry, joined, full, closed, finished, cancelled
    }

    private(set) var phase = Phase.loading
    private(set) var card: TournamentCard?
    private(set) var inviter: TournamentPerson?
    private(set) var me: MyTournament?
    /// The server's time, once a second.
    private(set) var now: Date
    let joining: ArenaJoining

    let entry: Entry
    private let inviterTag: String?
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let navigator: any Navigator
    @ObservationIgnored private var hasLeft = false

    init(_ entry: Entry, inviter: String?, services: AppServices, navigator: any Navigator) {
        self.entry = entry
        inviterTag = inviter
        self.services = services
        self.navigator = navigator
        now = services.clock.now
        joining = ArenaJoining(services: services, navigator: navigator)
        joining.onChanged = { [weak self] in Task { await self?.load() } }
    }

    private var code: String? {
        switch entry {
        case .invite(let code): code
        case .arena(_, let code): code ?? me?.accessCode ?? InviteText.code(in: me?.inviteUrl)
        }
    }

    // MARK: Loading

    func load() async {
        hasLeft = false
        now = services.clock.now
        do {
            if let invitation = try await invitation() {
                card = invitation.tournament
                inviter = invitation.inviter
                if services.session.isSignedIn { me = try? await services.api.value(.myTournament(invitation.tournament.slug)) }
            } else if case .arena(let slug, _) = entry {
                // A participant's answer has the code that opens an arena by invitation.
                if services.session.isSignedIn { me = try? await services.api.value(.myTournament(slug)) }
                card = try await services.api.value(APIRequest.tournament(slug, code: me?.accessCode).reloading()).tournament.card
            }
            phase = .ready
        } catch {
            if error.status == 404 || error.status == 410 {
                phase = .missing
            } else if card == nil, error.code != .cancelled {
                phase = .failed(error)
            }
        }
        if let card, state.isOpen, joining.takesUpIntent(card.slug) { await join() }
    }

    private func invitation() async throws(APIError) -> TournamentInvite? {
        let code: String? = switch entry {
        case .invite(let code): code
        case .arena(_, let code): code
        }
        guard let code else { return nil }
        return try await services.api.value(APIRequest.tournamentInvite(code, inviter: inviterTag).reloading())
    }

    /// Once a second while the card is on screen.
    func tick() { now = services.clock.now }

    // MARK: Shown

    var state: State {
        guard let card else { return .open }
        let phase = card.phase(at: now)
        if phase == .cancelled { return .cancelled }
        if phase == .finished { return .finished }
        if me?.participant == true { return .joined }
        return switch card.joinState(at: now) {
        case .open, .unknown: .open
        case .startingSoon: .startingSoon
        case .lateEntry: .lateEntry
        case .full: .full
        case .closed: .closed
        case .cancelled: .cancelled
        }
    }

    var untilStart: Milliseconds { card.map { Milliseconds($0.startsAt.timeIntervalSince(now) * 1000) } ?? 0 }
    private var isRunning: Bool { card.map { [.live, .finishing].contains($0.phase(at: now)) } ?? false }

    struct Notice: Hashable {
        enum Kind { case info, good, warn }
        var text: String
        var kind: Kind
    }

    var notice: Notice? {
        switch state {
        case .open: return nil
        case .startingSoon: return Notice(text: "Starting soon. Join now and you go straight to the lobby.", kind: .warn)
        case .lateEntry:
            let until = card?.lateEntryEnds.map { "Late entries are open until \(ArenaCopy.time($0))." } ?? "Late entries are open."
            return Notice(text: "The arena is running. \(until)", kind: .info)
        case .joined:
            if isRunning { return Notice(text: "You’re in. The arena is running.", kind: .good) }
            let start = card.map { ArenaCopy.start($0.startsAt, now: now) } ?? ""
            return Notice(text: "You’re in. The first games are paired at the start: \(start).", kind: .good)
        case .full: return Notice(text: "Tournament Full. \(ArenaCopy.full(card?.cap))", kind: .info)
        case .closed: return Notice(text: "Registration Closed. Late entries are over.", kind: .info)
        case .finished: return Notice(text: "This arena has finished.", kind: .info)
        case .cancelled: return Notice(text: "This tournament was cancelled.", kind: .info)
        }
    }

    enum Action: Hashable {
        case join(title: String)
        case openLobby, enterArena, watch, seeResults, findAnother

        var title: String {
            switch self {
            case .join(let title): title
            case .openLobby: "Open Lobby"
            case .enterArena: "Enter Arena"
            case .watch: "Watch the Arena"
            case .seeResults: "See Results"
            case .findAnother: "Find Another"
            }
        }
    }

    var action: Action {
        switch state {
        case .open, .startingSoon: .join(title: joining.gate?.title ?? "Join Tournament")
        case .lateEntry: .join(title: joining.gate?.title ?? "Join the Arena")
        case .joined: isRunning ? .enterArena : .openLobby
        case .full: isRunning ? .watch : .findAnother
        case .closed: .watch
        case .finished: .seeResults
        case .cancelled: .findAnother
        }
    }

    /// Under the button, when it leads to the membership.
    var gateNote: String? {
        guard state.isOpen, case .notMember(let reason) = joining.gate else { return nil }
        return MemberText.toJoin(reason)
    }

    // MARK: Buttons

    func run() {
        guard let card else { return }
        switch action {
        case .join: Task { await join() }
        case .openLobby, .enterArena, .watch: openArena()
        case .seeResults: navigator.replace(.tournamentResults(slug: card.slug))
        case .findAnother: openList()
        }
    }

    func openList() { navigator.replace(.tournaments()) }

    private func join() async {
        guard let card, let joined = await joining.join(card.slug, code: code, cap: card.cap) else { return }
        me = joined.me
        self.card?.players = joined.me.of
        now = services.clock.now
        announce("You’re in the \(card.name)")
        // With little time left the lobby opens by itself.
        guard untilStart < Milliseconds(ArenaRules.startingSoon * 1000) else { return }
        try? await Task.sleep(for: Self.joinedShown)
        openArena()
    }

    func disappear() { hasLeft = true }

    private func openArena() {
        guard !hasLeft, let card else { return }
        hasLeft = true
        navigator.replace(.tournament(slug: card.slug, code: card.visibility == .invite ? code : nil))
    }

    private static let joinedShown = Duration.seconds(1.5)
}

extension TournamentJoinModel.State {
    var isOpen: Bool { [.open, .startingSoon, .lateEntry].contains(self) }
}
