import Foundation
import RCData

/// Search in the pages, legends, positions, openings, help, the person's games and players (docs/native/analysis/09 §7).
@MainActor @Observable
final class SearchModel {
    struct Answer: Equatable {
        var hits: [SearchHit] = []
        var players: [PlayerCard] = []
        var isEmpty: Bool { hits.isEmpty && players.isEmpty }
    }

    enum State: Equatable {
        /// Fewer than two letters: the popular pages.
        case idle
        case results(Answer)
        case nothing(String)
        case failed(isOffline: Bool)
    }

    private static let pause = Duration.milliseconds(150)
    private static let timeout = Duration.seconds(8)
    private static let mostRemembered = 20
    private static let mostPerKind = 4

    var text = ""
    private(set) var state = State.idle
    private(set) var isSearching = false
    /// The last answers, the newest at the end.
    @ObservationIgnored private var remembered: [(question: Question, answer: Answer)] = []

    /// A guest and a signed-in person get different answers to the same words.
    private struct Question: Equatable {
        var query: String
        var signedIn: Bool
    }

    /// What is sent: lower case, single spaces, at most 64 characters.
    var query: String { String(text.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(64)) }

    /// One search. The caller cancels it when the text changes; the rows of before stay until the new ones are here.
    func search(_ query: String, api: any APIClientProtocol, signedIn: Bool) async {
        guard query.count >= 2 else {
            isSearching = false
            return state = .idle
        }
        let question = Question(query: query, signedIn: signedIn)
        if let known = remembered.last(where: { $0.question == question }) {
            isSearching = false
            return show(known.answer, for: query)
        }
        isSearching = true
        try? await Task.sleep(for: Self.pause)
        guard !Task.isCancelled else { return }
        do {
            var hits = APIRequest.search(query, limit: Self.mostPerKind, signedIn: signedIn)
            hits.timeout = Self.timeout
            var people = APIRequest.searchPlayers(query, signedIn: signedIn)
            people.timeout = Self.timeout
            // Players are an extra: without them the search still answers.
            async let players = try? api.value(people)
            let found = try await api.value(hits)
            let answer = Answer(hits: found.results.filter(SearchTarget.canOpen), players: await players?.items ?? [])
            guard !Task.isCancelled else { return }
            remember(answer, for: question)
            show(answer, for: query)
        } catch {
            guard !Task.isCancelled else { return }
            state = .failed(isOffline: error.isConnectivity)
        }
        isSearching = false
    }

    private func show(_ answer: Answer, for query: String) { state = answer.isEmpty ? .nothing(query) : .results(answer) }

    private func remember(_ answer: Answer, for question: Question) {
        remembered.removeAll { $0.question == question }
        remembered.append((question, answer))
        if remembered.count > Self.mostRemembered { remembered.removeFirst() }
    }
}

/// Where a search hit leads. The address of the web is not used: for the catalogue it is an old one.
enum SearchTarget {
    struct Page: Identifiable, Hashable {
        let id: String
        let title: String
        let subtitle: String
    }

    /// The popular pages, with the web's words. Prices and the blog are on the web only.
    static let pages = [
        Page(id: "home", title: "Home", subtitle: "Your next review and recent games"),
        Page(id: "play", title: "Play", subtitle: "Legend positions, bots, friends, online"),
        Page(id: "how", title: "How coaching works", subtitle: "Analysis, patterns and puzzles"),
        Page(id: "bank", title: "Mistake Bank", subtitle: "Positions from your own games"),
        Page(id: "legends", title: "Legends", subtitle: "Learn from Tal, Morphy, Fischer"),
        Page(id: "games", title: "My games", subtitle: "Every game, with reviews"),
        Page(id: "help", title: "Help center", subtitle: "Guides and answers"),
    ]

    static func route(_ hit: SearchHit) -> AppRoute? {
        switch hit.type {
        case .legend: .legend(slug: hit.ref)
        case .position: .legendPosition(slug: hit.ref)
        case .opening: .opening(slug: hit.ref)
        case .game: .review(ReviewLink(ref: hit.ref))
        case .help: .help
        case .page: route(page: hit.ref)
        case .unknown: nil
        }
    }

    static func route(page id: String) -> AppRoute? {
        switch id {
        case "home": .home
        case "play": .play()
        case "how": .howWeGrade
        case "bank": .mistakeBank()
        case "legends": .legends
        case "games": .games()
        case "help": .help
        default: nil
        }
    }

    static func canOpen(_ hit: SearchHit) -> Bool { route(hit) != nil }
}
