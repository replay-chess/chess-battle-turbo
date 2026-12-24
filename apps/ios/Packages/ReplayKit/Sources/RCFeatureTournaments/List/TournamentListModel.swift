import Foundation
import Observation
import RCData

/// Live, upcoming and finished arenas (docs/native/analysis/10 §8.2).
@MainActor @Observable
final class TournamentListModel {
    struct Page {
        var cards: [TournamentCard]
        var cursor: String?
        var loadedAt: Date
    }

    enum Phase: Hashable {
        case loading
        case failed(APIError)
        case ready
    }

    /// Nil until the counts say whether something is live.
    private(set) var tab: TournamentListTab?
    private(set) var counts: TournamentPage.Counts?
    private(set) var pages: [TournamentListTab: Page] = [:]
    private(set) var mine: [MyTournaments.Item] = []
    /// Why the tab on screen has no list, or no fresh one.
    private(set) var failure: APIError?
    private(set) var isLoadingMore = false
    private(set) var moreFailed = false
    var selected: String?
    /// The clock of the rows: it moves when a phase changes, not every second.
    private(set) var now: Date

    // The sheet "Join With an Invite Link".
    var isAskingForInvite = false
    var inviteText = "" { didSet { if inviteText != oldValue { inviteProblem = nil } } }
    private(set) var inviteProblem: String?

    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let navigator: any Navigator

    init(tab: TournamentListTab?, selected: String?, services: AppServices, navigator: any Navigator) {
        self.tab = tab
        self.selected = selected
        self.services = services
        self.navigator = navigator
        now = services.clock.now
    }

    // MARK: Shown

    var phase: Phase {
        if let tab, pages[tab] != nil { return .ready }
        return failure.map(Phase.failed) ?? .loading
    }

    var rows: [ArenaRow] {
        guard let tab, let page = pages[tab] else { return [] }
        return ArenaRow.merged(page.cards, mine: mine, tab: tab, now: now)
    }

    var hasMore: Bool { tab.flatMap { pages[$0]?.cursor } != nil }
    /// The list stands, but the last request for it failed.
    var isStale: Bool { phase == .ready && failure != nil }

    /// The row shown as a card: the tapped one, else the first.
    var open: ArenaRow? {
        let rows = rows
        return rows.first { $0.id == selected } ?? rows.first
    }

    func count(_ tab: TournamentListTab) -> Int {
        switch tab {
        case .live: counts?.live ?? 0
        case .upcoming: counts?.upcoming ?? 0
        case .finished: counts?.finished ?? 0
        }
    }

    // MARK: Loading

    /// When the screen comes to the front. A list younger than half a minute stays.
    func load() async {
        now = services.clock.now
        if let tab, let page = pages[tab], failure == nil, Date.now.timeIntervalSince(page.loadedAt) < Self.freshFor { return }
        await reload()
    }

    func reload() async {
        async let mine: Void = loadMine()
        if let tab {
            await fetch(tab)
        } else {
            // The first answer has all three counts, so it also says which tab to open.
            await fetch(.live)
            if tab == nil, let counts { await choose(counts.live > 0 ? .live : .upcoming) }
        }
        await mine
    }

    func choose(_ tab: TournamentListTab) async {
        guard tab != self.tab else { return }
        self.tab = tab
        selected = nil
        moreFailed = false
        failure = nil
        now = services.clock.now
        if pages[tab] == nil || Date.now.timeIntervalSince(pages[tab]?.loadedAt ?? .distantPast) >= Self.freshFor { await fetch(tab) }
    }

    private func fetch(_ tab: TournamentListTab) async {
        if pages[tab] == nil, let stored = await services.api.cached(.tournaments(tab)) {
            pages[tab] = Page(cards: stored.value.items, cursor: nil, loadedAt: .distantPast)
            counts = counts ?? stored.value.counts
        }
        do {
            let answer = try await services.api.send(APIRequest.tournaments(tab).reloading())
            pages[tab] = Page(cards: answer.value.items, cursor: answer.nextCursor, loadedAt: .now)
            counts = answer.value.counts ?? counts
            now = services.clock.now
            if self.tab == nil || self.tab == tab { failure = nil }
        } catch {
            if self.tab == nil || self.tab == tab, error.code != .cancelled { failure = error }
        }
    }

    private func loadMine() async {
        guard services.session.isSignedIn else { return mine = [] }
        // Without it the list only lacks its marks.
        if let answer = try? await services.api.value(.myTournaments()) { mine = answer.items }
    }

    func loadMore() async {
        guard let tab, let cursor = pages[tab]?.cursor, !isLoadingMore else { return }
        isLoadingMore = true
        moreFailed = false
        defer { isLoadingMore = false }
        do {
            let answer = try await services.api.send(APIRequest.tournaments(tab, cursor: cursor))
            let listed = Set(pages[tab]?.cards.map(\.slug) ?? [])
            pages[tab]?.cards += answer.value.items.filter { !listed.contains($0.slug) }
            pages[tab]?.cursor = answer.nextCursor
        } catch { moreFailed = error.code != .cancelled }
    }

    /// Until an arena on screen changes its phase, and a moment longer: then the server has done it too.
    func followPhases() async {
        while !Task.isCancelled {
            guard let next = rows.compactMap({ $0.card.nextChange(after: now) }).min() else { return }
            let wait = next.timeIntervalSince(services.clock.now) + Self.serverNeeds
            do { try await Task.sleep(for: .seconds(max(wait, 1))) } catch { return }
            await reload()
        }
    }

    private static let freshFor: TimeInterval = 30
    private static let serverNeeds: TimeInterval = 3

    // MARK: Buttons

    enum Action: Hashable {
        case enterArena, openLobby, join, seeResults

        var title: String {
            switch self {
            case .enterArena: "Enter Arena"
            case .openLobby: "Open Lobby"
            case .join: "Join"
            case .seeResults: "See Results"
            }
        }
    }

    func action(for row: ArenaRow) -> Action? {
        switch row.card.phase(at: now) {
        case .live, .finishing: .enterArena
        case .lobby: .openLobby
        case .upcoming: row.isMine ? .openLobby : .join
        case .finished: .seeResults
        case .cancelled, .unknown: nil
        }
    }

    func open(_ row: ArenaRow) {
        switch action(for: row) {
        case .enterArena, .openLobby: navigator.push(.tournament(slug: row.id))
        case .join: navigator.push(.tournamentJoin(slug: row.id))
        case .seeResults: navigator.push(.tournamentResults(slug: row.id))
        case nil: break
        }
    }

    func watchTopBoard(_ row: ArenaRow) { navigator.push(.tournament(slug: row.id, view: .board)) }

    func openInvite() {
        guard let route = InviteText.route(inviteText, router: LinkRouter(config: services.config)) else {
            inviteProblem = "That isn’t an invite link or code. Codes are 8 letters and digits."
            return
        }
        isAskingForInvite = false
        inviteText = ""
        navigator.push(route)
    }
}
