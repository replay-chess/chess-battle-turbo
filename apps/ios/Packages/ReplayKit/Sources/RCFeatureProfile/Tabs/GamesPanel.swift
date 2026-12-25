import Observation
import RCData
import RCDesign
import SwiftUI

/// The pages of one player's games under one result filter.
@MainActor
@Observable
final class PlayerGames {
    enum Outcome: String, CaseIterable, Hashable {
        case all = "All"
        case win = "Wins"
        case loss = "Losses"
        case draw = "Draws"
    }

    private(set) var rows: [GameRow]?
    private(set) var total: Int?
    private(set) var hasMore = false
    private(set) var failed = false
    private(set) var isLoading = false
    var outcome = Outcome.all {
        didSet { if outcome != oldValue { Task { await load() } } }
    }

    @ObservationIgnored private var cursor: String?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private let username: String
    @ObservationIgnored private let isOwn: Bool
    @ObservationIgnored private let services: AppServices

    init(username: String, isOwn: Bool, services: AppServices) {
        self.username = username
        self.isOwn = isOwn
        self.services = services
    }

    /// The archive has the imported games too; without a membership the page shows the public list.
    private var usesArchive: Bool { isOwn && services.session.isMember }

    func loadFirst() async { if rows == nil { await load() } }

    func reload() async { if rows != nil { await load(fresh: true) } }

    func load(fresh: Bool = false) async {
        generation += 1
        let mine = generation
        isLoading = true
        failed = false
        do {
            let page = try await services.api.send(fresh ? request(after: nil).reloading() : request(after: nil))
            guard mine == generation else { return }
            rows = page.value
            total = page.total ?? page.games?.filteredTotal
            cursor = page.nextCursor
            hasMore = cursor != nil
        } catch {
            guard mine == generation, error.code != .cancelled else { return }
            rows = nil
            failed = true
        }
        isLoading = false
    }

    func more() async {
        guard let cursor, !isLoading else { return }
        let mine = generation
        isLoading = true
        failed = false
        do {
            let page = try await services.api.send(request(after: cursor))
            guard mine == generation else { return }
            let known = Set((rows ?? []).map(\.ref))
            rows = (rows ?? []) + page.value.filter { !known.contains($0.ref) }
            self.cursor = page.nextCursor
            hasMore = page.nextCursor != nil
        } catch {
            guard mine == generation else { return }
            failed = error.code != .cancelled
        }
        isLoading = false
    }

    private func request(after cursor: String?) -> APIRequest<[GameRow]> {
        if usesArchive {
            let result = GamesFilter.Result(rawValue: "\(outcome)")
            return .myGames(GamesFilter(results: result.map { [$0] } ?? []), cursor: cursor)
        }
        return .games(of: username, PlayerGamesFilter(result: outcome == .all ? nil : GameOutcome(rawValue: "\(outcome)")), cursor: cursor)
    }
}

struct GamesPanel: View {
    @Bindable var games: PlayerGames
    let model: ProfileModel
    @Environment(\.navigator) private var navigator
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 0) {
            if textSize.isAccessibilitySize {
                RCSelect(PlayerGames.Outcome.allCases, selection: $games.outcome) { $0.rawValue }.accessibilityLabel("Results")
            } else {
                RCSegmented(PlayerGames.Outcome.allCases, selection: $games.outcome) { $0.rawValue }
            }
            HStack {
                Text(verbatim: count).rcTextStyle(RCType.overline).foregroundStyle(RCColor.textSoft)
                Spacer(minLength: RCSpacing.s8)
                if model.isOwn, model.isMember, games.total != 0 {
                    Button { navigator.push(.games()) } label: {
                        Text(verbatim: "Filters and Export").rcTextStyle(RCType.ui).underline().foregroundStyle(RCColor.text)
                            .frame(minHeight: RCSize.touchTarget).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                }
            }
            .frame(minHeight: RCSize.touchTarget)
            if let rows = games.rows {
                if rows.isEmpty { empty } else { list(rows) }
            } else if games.failed {
                PartError { await games.load() }
            } else {
                ProfileRowsSkeleton()
            }
        }
        .task { await games.loadFirst() }
    }

    private var count: String {
        guard let rows = games.rows, !rows.isEmpty else { return " " }
        guard let total = games.total, total > rows.count else { return "\(ProfileText.number(rows.count)) \(rows.count == 1 ? "game" : "games")" }
        return "\(rows.count) of \(ProfileText.number(total))"
    }

    @ViewBuilder private func list(_ rows: [GameRow]) -> some View {
        ForEach(rows) { row in
            VStack(spacing: 0) {
                if row.id != rows.first?.id { RCRule(RCColor.borderSubtle) }
                ProfileGameRow(row: row, isOwn: model.isOwn)
            }
            .onAppear { if row.id == rows.last?.id, !games.failed { Task { await games.more() } } }
        }
        if games.failed {
            PartError(text: "Couldn't load more games.") { await games.more() }
        } else if games.hasMore {
            RCSpinner().frame(maxWidth: .infinity, minHeight: RCSize.rowHub)
        }
    }

    @ViewBuilder private var empty: some View {
        if games.outcome != .all {
            RCEmptyState(
                "No Games Match", message: "Clear the filter to see all games.", style: .card,
                primary: .init("Show All Games") { games.outcome = .all })
        } else {
            RCEmptyState(
                "No Games Yet", message: model.isOwn ? "Your games appear here after you play or import them." : "Finished games appear here.",
                art: .emptyGames, style: .card, primary: model.isOwn ? .init("Play a Game") { navigator.switchTab(.play) } : nil)
        }
    }
}
