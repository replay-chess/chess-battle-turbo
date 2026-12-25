import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// The openings list: one family or all, page by page, or a search (docs/native/analysis/09 §5.9).
@MainActor @Observable
final class OpeningsModel {
    /// `meta` of the list.
    struct Page: Decodable {
        var nextCursor: String?
        var total: Int?
    }

    enum Status: Hashable {
        case browsing(total: Int?)
        case searching
        /// `isCut`: there are more, and only a longer search shows them.
        case matches(Int, isCut: Bool)
        case noMatch(String)
        case searchFailed(retryAfter: Int?)

        var text: String? {
            switch self {
            case .browsing(let total): total.map { LearnText.count($0, "opening") }
            case .searching: "Searching…"
            case .matches(let n, false): n == 1 ? "1 match" : "\(n) matches"
            case .matches(let n, true): "Showing the \(n) best matches. Refine your search."
            case .noMatch: nil
            case .searchFailed(let seconds?): "Couldn’t search the openings. Try again in \(seconds) s."
            case .searchFailed: "Couldn’t search the openings."
            }
        }
    }

    static let limit = 48
    private static let pause = Duration.milliseconds(200)

    private(set) var rows: [OpeningCard] = []
    private(set) var status = Status.browsing(total: nil)
    /// The first page did not come.
    private(set) var error: APIError?
    /// The list is on the screen from the device, and the server could not be asked.
    private(set) var isOffline = false
    private(set) var isLoading = true
    private(set) var isLoadingMore = false
    private(set) var couldNotLoadMore = false
    private(set) var hasMore = false
    var family: EcoFamily?
    var query = ""

    @ObservationIgnored private var cursor: String?
    @ObservationIgnored private var loaded: Key?
    /// What was asked for last. An answer to anything else is late and not shown.
    @ObservationIgnored private var wanted: Key?
    /// The line above the rows that are shown, for a search that is taken back before its answer.
    @ObservationIgnored private var settled = Status.browsing(total: nil)

    /// What the list shows. A change of it loads again.
    struct Key: Hashable {
        var family: EcoFamily?
        /// Nil: browsing.
        var search: String?
        var version: String?
    }

    init(family: EcoFamily? = nil) { self.family = family }

    var search: String? {
        let text = LearnText.openingQuery(query)
        return text.count >= 2 ? text : nil
    }

    func key(version: String?) -> Key { Key(family: family, search: search, version: version) }

    /// Loads the first page. A search waits for the person to stop typing; the rows of before stay until the new ones are
    /// here.
    func load(_ key: Key, from api: any APIClientProtocol, reload: Bool = false) async {
        wanted = key
        guard key != loaded || reload || error != nil else {
            isLoading = false
            return status = settled
        }
        isLoading = true
        if key.search != nil {
            status = .searching
            if !reload {
                try? await Task.sleep(for: Self.pause)
                if Task.isCancelled { return }
            }
        }
        let request = APIRequest.openings(
            search: key.search, family: key.family?.rawValue, limit: Self.limit, version: key.version)
        if key.search == nil, !reload, let stored = await api.cached(request), wanted == key { show(stored, for: key) }
        do {
            let answer = try await api.send(reload ? request.reloading() : request)
            guard wanted == key else { return }
            show(answer, for: key)
            error = nil
            isOffline = false
        } catch {
            guard error.code != .cancelled, !Task.isCancelled, wanted == key else { return }
            if key.search != nil {
                status = .searchFailed(retryAfter: error.retryAfter.map { max(1, Int($0.components.seconds)) })
                loaded = nil
            } else if loaded == key {
                isOffline = error.isConnectivity
            } else {
                self.error = error
                rows = []
                loaded = nil
            }
        }
        isLoading = false
    }

    func loadMore(from api: any APIClientProtocol) async {
        guard let key = loaded, key.search == nil, hasMore, !isLoadingMore, let cursor else { return }
        isLoadingMore = true
        couldNotLoadMore = false
        defer { isLoadingMore = false }
        do {
            let answer = try await api.send(
                .openings(family: key.family?.rawValue, cursor: cursor, limit: Self.limit, version: key.version))
            guard loaded == key else { return }
            let known = Set(rows.map(\.slug))
            rows += answer.value.filter { !known.contains($0.slug) }
            let page = try? answer.meta?.decode(Page.self)
            self.cursor = page?.nextCursor
            hasMore = page?.nextCursor != nil
        } catch {
            guard error.code != .cancelled, loaded == key else { return }
            // The catalogue changed on the server: its pages start anew.
            if error.fields["cursor"] != nil { return await load(key, from: api, reload: true) }
            couldNotLoadMore = true
        }
    }

    private func show(_ answer: APIResponse<[OpeningCard]>, for key: Key) {
        let page = try? answer.meta?.decode(Page.self)
        rows = answer.value
        loaded = key
        couldNotLoadMore = false
        cursor = key.search == nil ? page?.nextCursor : nil
        hasMore = cursor != nil
        if key.search == nil {
            status = .browsing(total: page?.total ?? (hasMore ? nil : rows.count))
        } else {
            status = rows.isEmpty ? .noMatch(query.trimmed) : .matches(rows.count, isCut: rows.count >= Self.limit)
        }
        settled = status
    }
}

/// LN8: the openings catalogue, all of it or one family.
struct OpeningsSection: View {
    /// Set on the page of one family: its own title.
    let page: EcoFamily?
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @State private var model: OpeningsModel

    init(family: EcoFamily? = nil) {
        page = family
        _model = State(initialValue: OpeningsModel(family: family))
    }

    var body: some View {
        LearnPage(scrollsToTop: model.family, searching: model.search == nil ? nil : AnyHashable(model.status), refresh: { await load(reload: true) }) {
            if model.isOffline { OfflineNote { await load(reload: true) } }
            VStack(alignment: .leading, spacing: RCSpacing.s16) {
                header
                if let error = model.error {
                    failure(error)
                } else {
                    RCSearchField("Search openings", text: $model.query).searchAnchor()
                    families
                    list
                }
            }
            .padding(RCSpacing.screenMargin)
        }
        .task(id: key) { await load() }
        .onChange(of: model.status) { report() }
    }

    private var key: OpeningsModel.Key { model.key(version: services.session.me?.catalogVersion) }

    private func load(reload: Bool = false) async { await model.load(key, from: services.api, reload: reload) }

    @ViewBuilder private var header: some View {
        if let page {
            VStack(alignment: .leading, spacing: RCSpacing.s8) {
                LearnHeader("\(page.letter) · \(page.name)", overline: "Learn · Chess openings")
                Text(verbatim: page.intro).rcTextStyle(RCType.body).foregroundStyle(RCColor.textSoft)
            }
            .frame(maxWidth: 640, alignment: .leading)
        } else {
            LearnHeader("Openings, by family", overline: "Learn · Chess openings")
        }
    }

    private var families: some View {
        RCFlow {
            RCChip("All", isOn: model.family == nil) { pick(nil) }
            ForEach(EcoFamily.allCases, id: \.self) { family in
                RCChip(family.chip, isOn: model.family == family) { pick(family) }
                    .accessibilityIdentifier("family-\(family.rawValue)")
            }
        }
    }

    private func pick(_ family: EcoFamily?) {
        guard model.family != family else { return }
        services.haptics.play(.valueStep)
        services.analytics.capture("openings_family_selected", ["family": .string(family?.letter ?? "all")])
        model.family = family
    }

    // MARK: The list

    @ViewBuilder private var list: some View {
        if let text = model.status.text {
            HStack(spacing: RCSpacing.s12) {
                Text(verbatim: text).rcTextStyle(RCType.axis).foregroundStyle(RCColor.textSoft)
                    .accessibilityIdentifier("openings-count")
                if case .searchFailed = model.status { RCButton("Try Again", kind: .text) { Task { await load(reload: true) } } }
            }
        }
        if case .noMatch(let query) = model.status {
            RCEmptyState(
                "No opening matches “\(query)”",
                message: "Try an ECO code like C50, a few moves like e4 e5 Nf3, or part of a name.", icon: .search, style: .card,
                primary: .init("Clear Search") { model.query = "" })
        } else if model.rows.isEmpty, model.isLoading {
            RCSkeletonGroup { LearnGrid(minimum: 300) { ForEach(0..<10, id: \.self) { _ in RCSkeleton(height: 84) } } }
        } else {
            LearnGrid(minimum: 300) {
                ForEach(model.rows) { opening in
                    OpeningRow(opening: opening) { navigator.push(.opening(slug: opening.slug)) }
                        .onAppear { if opening.slug == model.rows.last?.slug { Task { await model.loadMore(from: services.api) } } }
                }
            }
            .opacity(model.status == .searching ? RCOpacity.disconnected : 1)
            if model.isLoadingMore { RCSpinner(size: 20).frame(maxWidth: .infinity).padding(RCSpacing.s12) }
            if model.couldNotLoadMore {
                VStack(spacing: RCSpacing.s4) {
                    Text(verbatim: "Couldn’t load more.").rcTextStyle(RCType.ui).foregroundStyle(RCColor.textSoft)
                    RCButton("Try Again", kind: .text) { Task { await model.loadMore(from: services.api) } }
                }
                .frame(maxWidth: .infinity)
            }
        }
        Text(
            verbatim:
                "Opening names and lines from the Lichess chess-openings database (CC0). Opening popularity from the Lichess open database (CC0)."
        )
        .rcTextStyle(RCType.caption).foregroundStyle(RCColor.textSoft)
        .padding(.top, RCSpacing.s8)
    }

    @ViewBuilder private func failure(_ error: APIError) -> some View {
        LoadFailure(title: "The Openings Didn’t Load", message: "Something went wrong on our side. Try again in a moment.")
            .view(error) { await load(reload: true) }
        RCButton("Browse the Legends", kind: .text) { navigator.push(.legends) }.frame(maxWidth: .infinity)
    }

    private func report() {
        guard case .matches(let n, _) = model.status else { return }
        services.analytics.capture("openings_searched", ["results": .int(Int64(n))])
    }
}

/// One opening in the catalogue.
struct OpeningRow: View {
    let opening: OpeningCard
    let open: @MainActor () -> Void
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        LearnCardButton(action: open) {
            HStack(spacing: RCSpacing.s12) {
                RCMiniBoard(fen: opening.placement)
                VStack(alignment: .leading, spacing: RCSpacing.s4) {
                    let layout =
                        textSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: RCSpacing.s4))
                        : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: RCSpacing.s8))
                    layout {
                        Text(verbatim: opening.name.curly).rcTextStyle(RCType.button).foregroundStyle(RCColor.text)
                            .frame(maxWidth: textSize.isAccessibilitySize ? nil : .infinity, alignment: .leading)
                        RCTag(opening.eco)
                    }
                    Text(verbatim: opening.line).rcTextStyle(RCType.rating).foregroundStyle(RCColor.textSoft)
                        .lineLimit(textSize.isAccessibilitySize ? nil : 2)
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(RCSpacing.cardPaddingCompact)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(opening.name), \(opening.eco), \(opening.line)")
        .accessibilityIdentifier("opening-\(opening.slug)")
    }
}
