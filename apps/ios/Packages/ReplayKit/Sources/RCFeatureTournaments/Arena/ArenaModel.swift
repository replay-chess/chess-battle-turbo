import Foundation
import Observation
import RCChess
import RCData
import RCRealtime

/// One arena before and while it runs: the lobby and the live screen (docs/native/analysis/10 §8.4, §8.5). `ArenaRoom`
/// keeps what is loaded here up to date.
@MainActor @Observable
final class ArenaModel {
    enum Phase: Hashable {
        case loading
        case failed(APIError)
        case missing
        /// "not_enough_players", "admin", "stale"
        case cancelled(reason: String?)
        case ready
    }

    enum Stage: Hashable { case lobby, live }

    let slug: String
    let room: ArenaRoom
    let joining: ArenaJoining
    var view: TournamentView
    private(set) var phase = Phase.loading
    /// The server's time, once a second.
    private(set) var now: Date
    /// The clock of the searches and of the match card.
    private(set) var roomNow: Milliseconds
    private(set) var isStarting = false
    private(set) var isLeaving = false
    private(set) var isEnding = false
    /// Why Find Match did not search, and until when it is closed.
    private(set) var findProblem: String?
    private(set) var findAgain: Milliseconds?
    private(set) var standingsFailed = false
    private(set) var playersFailed = false
    private(set) var isLoadingMore = false
    private(set) var morePlayers: String?
    /// The answer to a search in the players.
    private(set) var found: [TournamentParticipant]?
    var search = ""

    @ObservationIgnored var toast: (String) -> Void = { _ in }
    @ObservationIgnored private let linkCode: String?
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let navigator: any Navigator
    @ObservationIgnored private var isShown = false
    @ObservationIgnored private var checkedAt = Date.distantPast
    @ObservationIgnored private var hasLeft = false

    init(_ slug: String, view: TournamentView?, code: String?, services: AppServices, navigator: any Navigator) {
        self.slug = slug
        self.view = view ?? .standings
        linkCode = code
        self.services = services
        self.navigator = navigator
        room = ArenaRoom(slug, myRef: services.session.me?.user.ref, realtime: services.realtime)
        joining = ArenaJoining(services: services, navigator: navigator)
        now = services.clock.now
        roomNow = room.now
        room.onReload = { [weak self] what in Task { await self?.reload(what) } }
        room.onOutcome = { [weak self] in self?.received($0) }
        joining.onChanged = { [weak self] in Task { await self?.reload(.snapshot) } }
    }

    // MARK: The screen's life

    func appear() {
        isShown = true
        hasLeft = false
        // Without an account there is no connection: the screen asks from time to time.
        if services.session.isSignedIn { room.attach() }
    }

    func disappear() {
        isShown = false
        room.detach()
    }

    func load() async {
        now = services.clock.now
        do {
            try await loadSnapshot(withMe: true)
            await loadList()
        } catch {
            show(error)
        }
        if let card, card.joinState(at: now).isOpen, me?.participant != true, joining.takesUpIntent(slug) { await join() }
    }

    private func show(_ error: APIError) {
        if error.status == 404 || error.status == 410 {
            phase = .missing
        } else if room.snapshot == nil, error.code != .cancelled {
            phase = .failed(error)
        }
    }

    private var code: String? { linkCode ?? room.me?.accessCode }

    private func loadSnapshot(withMe: Bool) async throws(APIError) {
        checkedAt = services.clock.now
        async let mine: Void = withMe ? loadMe() : ()
        do {
            room.snapshot = try await services.api.value(APIRequest.tournament(slug, code: code).reloading())
        } catch {
            await mine
            // Only a participant's own answer has the code of an arena by invitation.
            guard error.status == 404, let mine = code ?? InviteText.code(in: room.me?.inviteUrl) else { throw error }
            room.snapshot = try await services.api.value(APIRequest.tournament(slug, code: mine).reloading())
        }
        await mine
        now = services.clock.now
        switch card?.phase(at: now) {
        case .finished: openResults()
        case .cancelled: phase = .cancelled(reason: room.snapshot?.tournament.cancelledReason)
        default: phase = .ready
        }
    }

    private func loadMe() async {
        guard services.session.isSignedIn else {
            room.me = nil
            return
        }
        if let me = try? await services.api.value(.myTournament(slug)) { room.me = me }
    }

    /// The lobby shows the players, the arena the standings.
    func loadList() async {
        guard phase == .ready else { return }
        switch stage {
        case .lobby: await loadPlayers()
        case .live: await loadStandings(minVersion: nil)
        }
    }

    func loadPlayers() async {
        do {
            let answer = try await services.api.send(APIRequest.participants(slug, code: code).reloading())
            room.participants = answer.value
            morePlayers = answer.nextCursor
            playersFailed = false
        } catch { playersFailed = error.code != .cancelled }
    }

    func loadStandings(minVersion: Int?) async {
        do {
            room.standings = ArenaStandings(
                try await services.api.value(APIRequest.standings(slug, minVersion: minVersion, code: code).reloading()))
            standingsFailed = false
        } catch { standingsFailed = error.code != .cancelled }
    }

    private func reload(_ what: ArenaRoom.Reload) async {
        switch what {
        case .snapshot:
            let before = stage
            do { try await loadSnapshot(withMe: false) } catch { return }
            if stage != before { await loadList() }
        case .me: await loadMe()
        case .standings(let version): await loadStandings(minVersion: version)
        }
    }

    func loadMore() async {
        guard !isLoadingMore else { return }
        isLoadingMore = true
        defer { isLoadingMore = false }
        do {
            switch stage {
            case .lobby:
                guard let cursor = morePlayers else { return }
                let answer = try await services.api.send(.participants(slug, cursor: cursor, code: code))
                let known = Set((room.participants ?? []).map(\.player.ref))
                room.participants = (room.participants ?? []) + answer.value.filter { !known.contains($0.player.ref) }
                morePlayers = answer.nextCursor
            case .live:
                guard let last = room.standings?.lastRank else { return }
                room.standings?.append(try await services.api.value(APIRequest.standings(slug, after: last, code: code)))
            }
        } catch { if error.code != .cancelled { toast("Couldn’t load more. Try again.") } }
    }

    /// The search in the lobby's players, a moment after the last letter.
    func searchPlayers() async {
        let text = search.trimmingCharacters(in: .whitespaces)
        guard text.count >= 2 else {
            found = nil
            return
        }
        do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
        if let answer = try? await services.api.value(APIRequest.participants(slug, search: text, code: code)), !Task.isCancelled {
            found = answer
        }
    }

    // MARK: Time

    /// Once a second. The events of the room come first; this is for a lost one.
    func tick() async {
        now = services.clock.now
        roomNow = room.now
        guard phase == .ready, let card else { return }
        let phase = card.phase(at: now)
        let wait: TimeInterval? =
            switch phase {
            case .upcoming, .lobby: card.startsAt <= now ? 5 : nil
            case .finishing: 10
            case .live: services.session.isSignedIn ? nil : 30
            default: nil
            }
        guard let wait, now.timeIntervalSince(checkedAt) >= wait else { return }
        await reload(.snapshot)
        if phase == .live { await loadStandings(minVersion: nil) }
    }

    private func received(_ outcome: ArenaRoom.Outcome) {
        switch outcome {
        case .open(let ref): navigator.push(.game(ref: ref))
        case .ended(let isInGame):
            Task {
                if isInGame { try? await Task.sleep(for: .seconds(2)) }
                openResults()
            }
        case .cancelled(let reason):
            phase = .cancelled(reason: reason)
            announce("This tournament was cancelled. \(ArenaCopy.cancelled(reason))")
        }
    }

    func openResults() {
        guard !hasLeft, isShown || room.snapshot != nil else { return }
        hasLeft = true
        navigator.replace(.tournamentResults(slug: slug))
    }

    // MARK: Shown

    var card: TournamentCard? { room.snapshot?.tournament.card }
    var me: MyTournament? { room.me }
    var myRef: String? { services.session.me?.user.ref }

    var stage: Stage {
        switch card?.phase(at: now) {
        case .live, .finishing: .live
        default: .lobby
        }
    }

    var isClosed: Bool { card?.phase(at: now) == .finishing }
    var untilStart: Milliseconds { left(to: room.delayedTo.map(Date.init(serverTime:)) ?? card?.startsAt) }
    var untilEnd: Milliseconds { left(to: card?.endsAt) }
    private func left(to date: Date?) -> Milliseconds {
        date.map { max(0, Milliseconds(($0.timeIntervalSince(now) * 1000).rounded(.up))) } ?? 0
    }

    /// How much of the hour before the start is over.
    var lobbyShare: Double {
        guard let card else { return 0 }
        let whole = card.startsAt.timeIntervalSince(card.lobbyOpensAt)
        return whole > 0 ? min(max(1 - Double(untilStart) / 1000 / whole, 0), 1) : 0
    }

    var isEndingSoon: Bool { stage == .live && !isClosed && untilEnd <= Self.lastGames }
    private static let lastGames = 120_000

    /// The person first, then by seed.
    var players: [TournamentParticipant] {
        if let found { return found }
        let all = room.participants ?? []
        guard let mine = all.first(where: { $0.player.ref != nil && $0.player.ref == myRef }) else { return all }
        return [mine] + all.filter { $0.player.ref != mine.player.ref }
    }

    func justJoined(_ player: TournamentPerson) -> Bool {
        player.ref.flatMap { room.justJoined[$0] }.map { roomNow - $0 < ArenaRoom.justJoinedShown } ?? false
    }

    var hasMore: Bool { stage == .lobby ? morePlayers != nil && found == nil : room.standings.map { !$0.isComplete } ?? false }

    var inviteURL: URL? {
        if let mine = me?.inviteUrl.flatMap(URL.init(string:)) { return mine }
        return card?.visibility == .public ? services.config.webURL("/t/\(slug)/join") : nil
    }

    var shareText: String {
        card.map { "Join me in the \($0.name) on ReplayChess: \($0.clock.label), \(ArenaCopy.start($0.startsAt, now: now))." } ?? ""
    }

    /// Somebody else made this arena: its name and words can be reported.
    var reportTarget: ReportTarget? {
        guard let detail = room.snapshot?.tournament, let host = detail.host, let ref = host.ref, ref != myRef else { return nil }
        return .tournament(name: detail.card.name, hostRef: ref, hostName: host.displayName)
    }

    // MARK: The pairing card

    enum Pairing: Hashable {
        case idle, searching, matched, inGame, closed
        case watching(canJoin: Bool)

        var hasButton: Bool { self != .closed && self != .watching(canJoin: false) }
        /// The words explain the button and stand above it; "Find Match" explains itself.
        var saysFirst: Bool { self != .idle }
    }

    var pairing: Pairing {
        switch room.entry.state {
        case .matched: return .matched
        case .inGame: return .inGame
        case .searching: return .searching
        case .idle: break
        }
        guard me?.participant == true else { return .watching(canJoin: card?.joinState(at: now) == .lateEntry) }
        return isClosed ? .closed : .idle
    }

    var isPaused: Bool { services.system.notice.map { $0.mode == .active && !Set($0.affects).isDisjoint(with: [.all, .online]) } ?? false }
    var isConnected: Bool { services.realtime.status == .live }
    /// The connection is being made again. The first one, when the screen opens, is quick and not worth a word.
    var isReconnecting: Bool { [.reconnecting, .offline].contains(services.realtime.status) }
    var canFind: Bool { isConnected && !isPaused && (findAgain.map { roomNow >= $0 } ?? true) }
    var searched: Milliseconds { room.entry.since.map { max(0, roomNow - $0) } ?? 0 }
    var isSearchSlow: Bool { searched >= 60_000 }
    var opensIn: Milliseconds { room.entry.opensAt.map { max(0, $0 - roomNow) } ?? 0 }
    var rating: Int? { me?.row?.player.rating }

    struct Notice: Hashable {
        enum Kind { case info, warn }
        var text: String
        var kind = Kind.info
        var isDismissable = false
    }

    var notice: Notice? {
        if isPaused { return Notice(text: ArenaCopy.paused, kind: .warn) }
        if let findProblem { return Notice(text: findProblem, isDismissable: true) }
        if let banner = room.entry.banner { return Notice(text: ArenaCopy.searchEnded(banner, score: me?.row?.score), isDismissable: true) }
        if isEndingSoon, pairing == .idle || pairing == .searching { return Notice(text: ArenaCopy.endingSoon, kind: .warn) }
        return nil
    }

    func dismissNotice() {
        findProblem = nil
        services.realtime.arenas.dismissBanner(slug)
    }

    // MARK: Buttons

    func find() {
        guard pairing == .idle, canFind else { return }
        findProblem = nil
        if let reason = services.session.me?.entitlement, !reason.member {
            return navigator.showPaywall(reason.paywallReason, context: .tournaments)
        }
        services.haptics.play(.valueStep)
        Task {
            switch await room.find() {
            case .searching: break
            case .notConnected: findProblem = ArenaCopy.notConnected
            case .refused(let code, _, let ref, let retry):
                if code == .notMember || code == .paywall {
                    navigator.showPaywall(services.session.me?.entitlement.paywallReason ?? .expired, context: .tournaments)
                } else {
                    findProblem = ArenaCopy.findFailed(code)
                    if let retry { findAgain = room.now + retry }
                    if ref != nil { await loadMe() }
                }
            }
        }
    }

    func cancelSearch() {
        room.cancel()
        services.haptics.play(.valueStep)
    }

    func stateChanged(to state: ArenaEntry.State) {
        switch state {
        case .searching: announce("Finding an opponent")
        case .matched:
            services.sounds.play(.notify)
            services.haptics.play(.offerReceived)
            let entry = room.entry
            announce("Opponent found: \(entry.opponent?.displayName ?? "a player"). You play \(entry.side == .black ? "Black" : "White").")
        case .idle, .inGame: break
        }
    }

    func join() async {
        guard let joined = await joining.join(slug, code: linkCode ?? me?.accessCode, cap: card?.cap) else {
            if let problem = joining.problem { toast(problem) }
            return
        }
        room.me = joined.me
        room.snapshot?.tournament.card.players = joined.me.of
        toast("You’re in the \(card?.name ?? "tournament")")
        await loadList()
    }

    func start() {
        guard !isStarting else { return }
        isStarting = true
        Task {
            defer { isStarting = false }
            do throws(APIError) {
                _ = try await services.api.value(.startTournament(slug))
                await reload(.snapshot)
                await loadMe()
            } catch { toast(ArenaCopy.startFailed(error)) }
        }
    }

    func end() {
        guard !isEnding else { return }
        isEnding = true
        Task {
            defer { isEnding = false }
            do throws(APIError) {
                let ended = try await services.api.value(.endTournament(slug))
                room.snapshot?.tournament.card.endsAt = ended.endsAt
                toast("The arena ends when the games in progress finish.")
            } catch { toast(error.isConnectivity ? "You’re offline. The arena goes on." : "The arena didn’t end. Try again.") }
        }
    }

    func leave() {
        guard !isLeaving else { return }
        isLeaving = true
        Task {
            defer { isLeaving = false }
            do throws(APIError) {
                _ = try await services.api.value(APIRequest<NoContent>.leaveTournament(slug))
                toast("You left the tournament")
                await loadMe()
                await loadPlayers()
                try? await loadSnapshot(withMe: false)
            } catch { toast(ArenaCopy.leaveFailed(error)) }
        }
    }

    func report() { if let reportTarget { navigator.present(.report(reportTarget)) } }
    func openPlayer(_ player: TournamentPerson) { if let name = player.username { navigator.push(.player(username: name)) } }
    func watch(_ ref: String) { navigator.push(.game(ref: ref)) }
}
