import Foundation
import Observation
import RCData
import RCRealtime

@MainActor @Observable
final class BankModel {
    /// Everything, or its first page when the bank is large.
    let whole: ScreenLoad<BankPage>
    /// A large bank is filtered by the server.
    private(set) var part: ScreenLoad<BankPage>?
    private(set) var tab: BankLink.View
    private(set) var filter: BankFilter
    /// The person chose a tab or a filter: "All caught up" makes room for the list.
    private(set) var hasChosen: Bool
    private(set) var isLoadingMore = false
    let starter: SessionStarter
    var say: (BankNews) -> Void = { _ in }

    private var further: [BankRow] = []
    private var cursor: String?
    private var removed: Set<String> = []
    @ObservationIgnored private var removals: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let undoTime: Duration
    @ObservationIgnored private var released: Date?

    init(_ services: AppServices, _ link: BankLink, undoTime: Duration = .seconds(6)) {
        self.services = services
        self.undoTime = undoTime
        whole = ScreenLoad(services.api) { .bank() }
        tab = link.view ?? .all
        filter = BankFilter(theme: link.theme, phase: link.phase, source: link.source)
        hasChosen = link != BankLink()
        starter = SessionStarter(services)
    }

    // MARK: What is on the screen

    var isComplete: Bool { whole.response?.isComplete ?? false }
    private var isWhole: Bool { isComplete || (tab == .all && filter.isEmpty) }
    private var shown: ScreenLoad<BankPage> { isWhole ? whole : part ?? whole }
    var isLoadingFilter: Bool { !isWhole && part?.isLoading == true }

    /// The head: counts, facets, what comes next.
    var page: BankPage? { whole.value.map { BankRules.without(removed, $0) } }

    /// Rows that pass the filters, on both tabs.
    var pool: [BankRow] {
        let rows = (shown.value?.rows ?? []) + further
        return rows.filter { !removed.contains($0.cardRef) && filter.matches($0) }
    }

    var sections: [BankRules.Section] {
        page.map { BankRules.sections(pool, tab: tab, counts: $0.counts, isFiltered: !filter.isEmpty) } ?? []
    }

    /// Below the due list: what comes later.
    var later: [BankRow] { tab == .due && filter.isEmpty ? pool.filter { !$0.isDue } : [] }

    var button: BankRules.Button? { page.flatMap { BankRules.button($0, pool: pool, tab: tab, filter: filter) } }
    var isCaughtUp: Bool { page?.state == .caughtUp && !hasChosen }
    /// How many the filters leave; nil when only the server knows.
    var matching: Int? { cursor == nil ? (tab == .due ? pool.filter(\.isDue).count : pool.count) : nil }

    func count(_ tab: BankLink.View) -> String? {
        guard let page else { return nil }
        if filter.isEmpty { return "\(tab == .due ? page.counts.dueRaw : page.counts.all)" }
        guard cursor == nil else { return nil }
        return "\(tab == .due ? pool.filter(\.isDue).count : pool.count)"
    }

    var total: String {
        guard let page else { return "" }
        if tab == .due { return "\(filter.isEmpty ? page.counts.dueRaw : pool.filter(\.isDue).count) due" }
        return filter.isEmpty ? "\(page.counts.all) in bank" : "\(pool.count)\(cursor == nil ? "" : "+") in bank"
    }

    // MARK: Choosing

    func choose(tab: BankLink.View) {
        guard tab != self.tab else { return }
        self.tab = tab
        chose()
    }

    func choose(_ filter: BankFilter) {
        guard filter != self.filter else { return }
        self.filter = filter
        services.analytics.capture("bank_filter_applied", ["filters": .int(Int64(filter.count))])
        chose()
    }

    private func chose() {
        hasChosen = true
        Task { await loadPart() }
    }

    private func loadPart() async {
        further = []
        cursor = nil
        guard !isWhole else {
            cursor = isComplete ? nil : whole.response?.nextCursor
            return
        }
        let part = part ?? ScreenLoad(services.api) { [weak self] in .bank(self?.link ?? BankLink()) }
        self.part = part
        await part.load(fresh: true)
        cursor = part.response?.nextCursor
    }

    private var link: BankLink { BankLink(view: tab, theme: filter.theme, phase: filter.phase, source: filter.source) }

    // MARK: Loading

    func loaded() async {
        if part == nil, further.isEmpty { await loadPart() }
    }

    func refresh() async {
        await whole.load(fresh: true)
        await loadPart()
        if let badges = try? await services.api.value(.badges().reloading()) { services.session.update { $0.badges = badges } }
    }

    /// The last rows came into view.
    func loadMore() async {
        guard let next = cursor, !isLoadingMore else { return }
        isLoadingMore = true
        defer { isLoadingMore = false }
        guard let answer = try? await services.api.send(.bankNext(link, cursor: next)), cursor == next else { return }
        let known = Set(((shown.value?.rows ?? []) + further).map(\.cardRef))
        further += answer.value.rows.filter { !known.contains($0.cardRef) }
        cursor = answer.nextCursor
    }

    func listen() async {
        for await event in services.realtime.events(["bank:due_changed", "mistakes:added", "analysis:batch", RealtimeEvent.resync]) {
            _ = event
            whole.changed()
        }
    }

    /// New cards are released at a fixed time.
    func watchTheClock() async {
        while !Task.isCancelled {
            guard let release = whole.value?.nextBatch?.at, release != released else { return }
            let left = release.timeIntervalSince(services.clock.now)
            guard left < 86_400 else { return }
            guard (try? await Task.sleep(for: .seconds(max(0, left) + 0.5))) != nil else { return }
            released = release
            await refresh()
        }
    }

    // MARK: Taking a card out

    /// The row goes at once; the server hears of it when the undo time is over, or when the screen goes away (§5.6).
    func remove(_ row: BankRow) {
        removed.insert(row.cardRef)
        removals[row.cardRef] = Task { [undoTime, weak self] in
            guard (try? await Task.sleep(for: undoTime)) != nil else { return }
            await self?.confirm(row.cardRef)
        }
        say(.removed(row))
    }

    func undo(_ row: BankRow) {
        guard let task = removals.removeValue(forKey: row.cardRef) else { return }
        task.cancel()
        removed.remove(row.cardRef)
        services.analytics.capture("bank_card_removed", ["undo": true])
    }

    func confirmAll() {
        for ref in removals.keys {
            removals[ref]?.cancel()
            Task { await confirm(ref) }
        }
    }

    private func confirm(_ ref: String) async {
        guard removals.removeValue(forKey: ref) != nil else { return }
        do {
            // Survives a lost connection: the queue sends it later.
            let request = APIRequest<NoContent>.removeCard(ref)
            let result = try await services.writes.deliver(QueuedWrite(id: "bank:\(ref)", request))
            // Gone already is as good as removed.
            if case .refused(_, let error) = result, error.code != .notFound { throw error }
            services.analytics.capture("bank_card_removed", ["undo": false])
        } catch {
            removed.remove(ref)
            say(.notRemoved)
        }
    }

    // MARK: Starting

    func start(_ button: BankRules.Button) async -> TrainSession.ID? {
        switch button {
        case .resume(let ref, _): return ref
        case .start(let filter, let isPractice, _):
            return await starter.start(.bank(source: .bank, filter: filter, practice: isPractice)) { say(.failed($0)) }?.ref
        }
    }

    func solve(_ row: BankRow) async -> TrainSession.ID? {
        services.analytics.capture("bank_solve_one_clicked", ["mastery": .int(Int64(row.mastery))])
        return await starter.start(.bank(source: .solveOne, cards: [row.cardRef])) { say(.failed($0)) }?.ref
    }
}

enum BankNews { case removed(BankRow), notRemoved, failed(String) }
