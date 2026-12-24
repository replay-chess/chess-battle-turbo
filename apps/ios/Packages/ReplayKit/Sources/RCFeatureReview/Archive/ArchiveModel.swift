import Foundation
import Observation
import RCData
import RCRealtime

/// My Games: pages, filters, and what changes while the screen is open.
@MainActor @Observable
final class ArchiveModel {
    enum Phase: Equatable {
        case loading
        case ready
        case failed(APIError)
        /// No membership, and the server lets this person read nothing.
        case locked(PaywallReason)
    }

    enum More: Equatable { case none, idle, loading, failed }

    private(set) var phase = Phase.loading
    private(set) var rows: [GameRow] = []
    private(set) var more = More.none
    private(set) var counts: GamesPageMeta.Counts?
    /// The rows on the screen belong to the filter before.
    private(set) var isChanging = false
    /// The rows are from the last visit; the server could not be asked.
    private(set) var isStale = false
    private(set) var filter: GamesFilter
    private(set) var importing: ImportRun?
    private(set) var linked: Set<ChessProvider> = []

    var searchText: String {
        didSet { if searchText != oldValue { searchChanged() } }
    }

    private let api: any APIClientProtocol
    private let clock: any Clock<Duration>
    private var cursor: String?
    private var pages = 0
    private var load: Task<Void, Never>?
    private var typing: Task<Void, Never>?
    private var refetch: Task<Void, Never>?
    private var needsRefetch = false

    init(filter: GamesFilter, api: any APIClientProtocol, clock: any Clock<Duration> = ContinuousClock()) {
        self.filter = filter
        self.api = api
        self.clock = clock
        searchText = filter.search ?? ""
    }

    // MARK: Loading

    /// When the screen appears: what is on the device first, then the server.
    func appeared() async {
        guard pages == 0 else { return }
        await start(.myGames(filter), showsCached: true)
    }

    func retry() async { await start(.myGames(filter).reloading()) }

    /// Pull to refresh, and after events.
    func refresh() async {
        guard let page = try? await api.send(.myGames(filter).reloading()) else { return isStale = !rows.isEmpty }
        merge(page)
    }

    private func start(_ request: APIRequest<[GameRow]>, showsCached: Bool = false) async {
        load?.cancel()
        let task = Task {
            if showsCached, let stored = await api.cached(request), !Task.isCancelled { take(stored, isStale: false) }
            do throws(APIError) {
                let page = try await api.send(request)
                if !Task.isCancelled { take(page, isStale: false) }
            } catch {
                if !Task.isCancelled, error.code != .cancelled { failed(error) }
            }
            if !Task.isCancelled { isChanging = false }
        }
        load = task
        await task.value
    }

    private func failed(_ error: APIError) {
        if let reason = error.paywallReason {
            phase = .locked(reason)
        } else if phase == .ready, !isChanging {
            isStale = true
        } else {
            rows = []
            phase = .failed(error)
        }
    }

    private func take(_ page: APIResponse<[GameRow]>, isStale: Bool) {
        rows = page.value
        cursor = page.games?.nextCursor
        counts = page.games?.counts ?? counts
        pages = 1
        more = cursor == nil ? .none : .idle
        self.isStale = isStale
        phase = .ready
    }

    /// A fresh first page above the further ones that are already there.
    private func merge(_ page: APIResponse<[GameRow]>) {
        guard phase == .ready, pages > 1, let last = page.value.last else { return take(page, isStale: false) }
        let fresh = Set(page.value.map(\.ref))
        rows = page.value + rows.filter { !fresh.contains($0.ref) && $0.playedAt <= last.playedAt }
        counts = page.games?.counts ?? counts
        isStale = false
    }

    /// A row near the end came into view.
    func reached(_ row: GameRow) {
        guard more == .idle, let index = rows.lastIndex(of: row), index >= rows.count - 8 else { return }
        Task { await loadMore() }
    }

    func loadMore() async {
        guard let cursor, more != .loading else { return }
        more = .loading
        let filter = filter
        do {
            let page = try await api.send(.myGames(filter, cursor: cursor))
            guard filter == self.filter, cursor == self.cursor else { return }
            let known = Set(rows.map(\.ref))
            rows += page.value.filter { !known.contains($0.ref) }
            self.cursor = page.games?.nextCursor
            pages += 1
            more = self.cursor == nil ? .none : .idle
        } catch {
            if filter == self.filter { more = .failed }
        }
    }

    // MARK: Filters

    func apply(_ next: GamesFilter) {
        guard next != filter else { return }
        filter = next
        if GamesFilter.search(searchText) != next.search { searchText = next.search ?? "" }
        isChanging = true
        more = .none
        cursor = nil
        Task { await start(.myGames(next)) }
    }

    func remove(_ chip: GamesFilter.Chip) {
        var next = filter
        next.remove(chip)
        apply(next)
    }

    func clearFilters() {
        var next = filter
        next.clearChips()
        next.search = nil
        apply(next)
    }

    func clearSearch() { searchText = "" }

    func select(_ source: GamesFilter.Source?) {
        var next = filter
        next.source = source
        apply(next)
    }

    /// Typing waits for a pause; an empty field is applied at once.
    private func searchChanged() {
        typing?.cancel()
        let search = GamesFilter.search(searchText)
        guard search != filter.search else { return }
        typing = Task {
            if !searchText.isEmpty { try? await clock.sleep(for: .milliseconds(250)) }
            guard !Task.isCancelled else { return }
            var next = filter
            next.search = search
            apply(next)
        }
    }

    /// How many games a filter would show, for the button of the filter sheet.
    func total(of filter: GamesFilter) async -> Int? { try? await api.send(.myGames(filter, limit: 0)).games?.filteredTotal }

    /// All, Replay Chess and the sites with games or a link. Nil when there is only one place games come from.
    var tabs: [GamesFilter.Source?]? {
        guard let counts else { return nil }
        let sites = [GamesFilter.Source.chesscom, .lichess].filter {
            count($0, counts) > 0 || filter.source == $0 || linked.contains($0 == .lichess ? .lichess : .chesscom)
        }
        return sites.isEmpty ? nil : [nil, .replay] + sites.map(Optional.some)
    }

    func count(_ source: GamesFilter.Source?) -> Int { counts.map { count(source, $0) } ?? 0 }

    private func count(_ source: GamesFilter.Source?, _ counts: GamesPageMeta.Counts) -> Int {
        switch source {
        case nil: counts.all
        case .replay: counts.replay ?? 0
        case .chesscom: counts.chesscom ?? 0
        case .lichess: counts.lichess ?? 0
        }
    }

    // MARK: Imports

    func loadImports() async {
        if let accounts = try? await api.value(.accounts()) { linked = Set(accounts.items.map(\.provider)) }
        await loadImportStatus()
    }

    private func loadImportStatus() async {
        guard let status = try? await api.value(.importStatus()) else { return }
        importing = status.runs.first { $0.status == .running || $0.status == .queued }
    }

    // MARK: While the screen is open

    static let events: Set<String> = [
        "games:changed", "analysis:batch", "analysis:queued", "analysis:progress", "analysis:done", "analysis:failed", "import:progress",
        "import:finished", "import:failed", RealtimeEvent.resync,
    ]

    func take(_ event: RealtimeEvent) {
        switch event.name {
        case "games:changed", "analysis:batch", RealtimeEvent.resync: refetchSoon()
        case "import:progress", "import:finished", "import:failed":
            Task { await loadImportStatus() }
            if event.name != "import:progress" { refetchSoon() }
        default:
            guard let change = AnalysisEvent(event), let index = rows.firstIndex(where: { $0.ref == change.ref }) else { return }
            switch change.kind {
            case .queued: rows[index].analysisStatus = .queued
            case .progress: rows[index].analysisStatus = .running
            case .failed: rows[index].analysisStatus = .failed
            case .done(let done):
                rows[index].analysisStatus = .done
                rows[index].accuracy = done.accuracy
                rows[index].momentsCount = done.momentsCount
                rows[index].headline = done.headline
            case .writing, .text: break
            }
        }
    }

    /// At most one request every ten seconds; the last change is never lost.
    private func refetchSoon() {
        needsRefetch = true
        guard refetch == nil else { return }
        refetch = Task {
            while needsRefetch {
                needsRefetch = false
                await refresh()
                try? await clock.sleep(for: .seconds(10))
            }
            refetch = nil
        }
    }
}
