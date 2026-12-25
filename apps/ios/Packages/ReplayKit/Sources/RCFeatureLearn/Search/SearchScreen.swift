import RCBoard
import RCChess
import RCData
import RCDesign
import SwiftUI

/// SY13: one field for everything.
struct SearchScreen: View {
    @Environment(\.services) private var services
    @Environment(\.navigator) private var navigator
    @State private var model = SearchModel()
    @State private var retries = 0
    @FocusState private var isTyping: Bool

    private struct Key: Hashable {
        let query: String
        let signedIn: Bool
        let retries: Int
    }

    var body: some View {
        VStack(spacing: 0) {
            RCSearchField("Positions, legends, pages", text: $model.text)
                .focused($isTyping)
                .accessibilityIdentifier("search-field")
                .frame(maxWidth: Self.maxWidth)
                .padding(.horizontal, RCSpacing.screenMargin)
                .padding(.vertical, RCSpacing.s12)
                .frame(maxWidth: .infinity)
            RCRule()
            ScrollView {
                content
                    .frame(maxWidth: Self.maxWidth, alignment: .leading)
                    .padding(.vertical, RCSpacing.s20)
                    .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.immediately)
        }
        .task(id: Key(query: model.query, signedIn: services.session.isSignedIn, retries: retries)) {
            await model.search(model.query, api: services.api, signedIn: services.session.isSignedIn)
        }
        .onAppear { if model.text.isEmpty { isTyping = true } }
        .onChange(of: model.state) { announce() }
    }

    private static var maxWidth: CGFloat { 720 }

    @ViewBuilder private var content: some View {
        switch model.state {
        case .idle:
            if model.isSearching { waiting } else { popular }
        case .results(let answer):
            results(answer).opacity(model.isSearching ? RCOpacity.disconnected : 1)
        case .nothing(let query):
            RCEmptyState(
                "Nothing matches “\(query)”", message: "The help center has guides for every page.", icon: .search, style: .card,
                primary: .init("Open the Help Center") { navigator.push(.help) }, link: .init("Clear Search") { clear() })
        case .failed(let isOffline):
            RCEmptyState(
                isOffline ? "You’re Offline" : "The Search Didn’t Answer",
                message: isOffline ? "Search needs a connection. Legends and openings you have opened still work." : "Try again in a moment.",
                icon: isOffline ? .offline : .statusWarn, style: .card, primary: .init("Try Again", icon: .retry) { retries += 1 }
            )
            .onReconnect { retries += 1 }
        }
    }

    private var waiting: some View {
        RCSkeletonGroup { ForEach(0..<6, id: \.self) { _ in RCSkeletonRow().padding(.horizontal, RCSpacing.screenMargin) } }
    }

    private var popular: some View {
        RCRowGroup("Popular pages") {
            ForEach(SearchTarget.pages) { page in
                RCRow(page.title, subtitle: page.subtitle, icon: Self.icon(page: page.id)) {
                    if let route = SearchTarget.route(page: page.id) { navigator.push(route) }
                }
            }
        }
    }

    private func results(_ answer: SearchModel.Answer) -> some View {
        VStack(alignment: .leading, spacing: RCSpacing.s24) {
            if !answer.hits.isEmpty {
                RCRowGroup("Search results") {
                    ForEach(answer.hits) { hit in
                        RCRow(hit.title, subtitle: hit.subtitle, action: { open(hit) }, leading: { picture(hit) }, trailing: { RCRowArrow() })
                            .accessibilityIdentifier("hit-\(hit.id)")
                    }
                }
            }
            if !answer.players.isEmpty {
                RCRowGroup("Players") {
                    ForEach(answer.players) { player in
                        RCRow(
                            player.displayName, subtitle: Self.line(player), action: { navigator.push(.player(username: player.username)) },
                            leading: {
                                RCAvatarView(player.displayName, seed: player.username, url: player.avatarUrl.flatMap(URL.init(string:)), size: 44)
                                    .accessibilityHidden(true)
                            }, trailing: { RCRowArrow() })
                    }
                }
            }
        }
    }

    @ViewBuilder private func picture(_ hit: SearchHit) -> some View {
        switch hit.type {
        case .legend: RCAvatarView(hit.title, size: 44, look: .ink).accessibilityHidden(true)
        case .position, .opening:
            if let fen = hit.fen { RCMiniBoard(fen: fen, size: 44) } else { icon(.openingLines) }
        case .game: icon(.tabReview)
        case .help: icon(.help)
        case .page, .unknown: icon(Self.icon(page: hit.ref))
        }
    }

    /// In the width of the pictures, so that all titles start on one line.
    private func icon(_ icon: RCIcon) -> some View { RCRowIcon(icon).frame(width: 44, height: 44) }

    private static func icon(page: String) -> RCIcon {
        switch page {
        case "home": .tabHome
        case "play": .tabPlay
        case "bank": .mistakeBank
        case "legends": .tabLearn
        case "games": .tabReview
        case "help": .help
        default: .info
        }
    }

    private static func line(_ player: PlayerCard) -> String? { player.headline.map { "\($0.label) \($0.rating)" } }

    private func open(_ hit: SearchHit) {
        guard let route = SearchTarget.route(hit) else { return }
        isTyping = false
        if hit.type == .game {
            navigator.openForMember(route, services, surface: "search")
        } else {
            navigator.push(route)
        }
    }

    private func clear() {
        model.text = ""
        isTyping = true
    }

    private func announce() {
        let words: String? =
            switch model.state {
            case .idle: nil
            case .results(let answer): LearnText.count(answer.hits.count + answer.players.count, "result")
            case .nothing(let query): "Nothing matches \(query)"
            case .failed: "The search failed"
            }
        if let words { AccessibilityNotification.Announcement(words).post() }
    }
}
