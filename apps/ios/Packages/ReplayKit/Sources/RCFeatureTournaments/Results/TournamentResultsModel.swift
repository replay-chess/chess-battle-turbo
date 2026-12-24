import Foundation
import Observation
import RCChess
import RCData
import RCDesign

/// A finished arena: the podium, the person's own arena, all places (docs/native/analysis/10 §8.6).
@MainActor @Observable
final class TournamentResultsModel {
    enum Phase: Hashable {
        case loading
        case failed(APIError)
        case missing
        case ready
    }

    enum Part: Hashable { case games, standings }

    private(set) var phase = Phase.loading
    private(set) var results: TournamentResults?
    private(set) var mine: MyTournamentResults?
    var part = Part.games

    let slug: String
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let navigator: any Navigator

    init(_ slug: String, services: AppServices, navigator: any Navigator) {
        self.slug = slug
        self.services = services
        self.navigator = navigator
    }

    var myRef: String? { services.session.me?.user.ref }

    func load() async {
        if results == nil, let stored = await services.api.cached(.tournamentResults(slug)) { show(stored.value) }
        async let own: Void = loadMine()
        do {
            show(try await fetch())
        } catch {
            if error.reason == "not_finished" || error.status == 409 {
                navigator.replace(.tournament(slug: slug))
            } else if error.status == 404 || error.status == 410 {
                phase = .missing
            } else if results == nil, error.code != .cancelled {
                phase = .failed(error)
            }
        }
        await own
    }

    private func show(_ answer: TournamentResults) {
        results = answer
        phase = .ready
    }

    private func fetch() async throws(APIError) -> TournamentResults {
        do {
            return try await services.api.value(.tournamentResults(slug))
        } catch {
            // An arena by invitation: only a participant's own answer has its code.
            guard error.status == 404, services.session.isSignedIn, let me = try? await services.api.value(.myTournament(slug)),
                let code = me.accessCode ?? InviteText.code(in: me.inviteUrl)
            else { throw error }
            return try await services.api.value(.tournamentResults(slug, code: code))
        }
    }

    private func loadMine() async {
        guard services.session.isSignedIn else { return mine = nil }
        // 404: the person did not take part.
        if let answer = try? await services.api.value(.myTournamentResults(slug)) { mine = answer }
    }

    /// The reviews of the last games finish after the arena: their notes and moments come in one by one.
    func followReviews() async {
        guard let mine, mine.pendingAnalyses > 0 else { return }
        let hold = services.realtime.hold(.review)
        defer { hold.release() }
        for await _ in services.realtime.events("analysis:done") {
            await loadMine()
            if self.mine?.pendingAnalyses == 0 { return }
        }
    }

    // MARK: Shown

    /// Somebody who took part and played.
    var hasGames: Bool { mine?.played == true && !(mine?.rows.isEmpty ?? true) }
    /// Second, first, third.
    var podium: [StandingRow] {
        let top = Array((results?.podium ?? []).prefix(3))
        return top.count > 1 ? [top[1], top[0]] + top.dropFirst(2) : top
    }

    // MARK: Buttons

    func reviewGames() { navigator.push(.games(GamesFilter(tournament: slug))) }
    func openGame(_ ref: String) { navigator.push(.review(ReviewLink(ref: ref))) }
    func openNext() { navigator.push(.tournaments(tab: .upcoming)) }
    func openPlayer(_ player: TournamentPerson) { if let name = player.username { navigator.push(.player(username: name)) } }
}

/// The sentences of the results (`copy.ts`).
enum ResultsCopy {
    static func headline(_ r: MyTournamentResults) -> String {
        r.rank.map { "\(ArenaCopy.ordinal($0)) of \(r.of)" } ?? ArenaCopy.players(r.of)
    }

    /// "11 pts · 6 games · 4W 1D 1L · Blitz +11"
    static func stats(_ r: MyTournamentResults, pool: TimeClass) -> String {
        var parts = ["\(r.score) pts", ArenaCopy.games(r.games), "\(r.w)W \(r.d)D \(r.l)L"]
        if let delta = r.ratingDelta { parts.append("\(pool.rawValue.capitalized) \(delta >= 0 ? "+" : "−")\(abs(delta))") }
        return parts.joined(separator: " · ")
    }

    static func story(_ r: MyTournamentResults) -> String {
        var parts: [String] = []
        if let best = r.bestGame { parts.append("Your best game: \(best.headline) against \(best.opponent.displayName).") }
        if let moments = r.coachMoments {
            let count = moments == 0 ? "no moments" : "\(moments) \(moments == 1 ? "moment" : "moments")"
            parts.append("The coach flagged \(count) across your \(r.games == 1 ? "game" : "\(r.games) games").")
        }
        if r.pendingAnalyses > 0 { parts.append("Coach notes arrive when your reviews finish.") }
        return parts.joined(separator: " ")
    }

    static func points(_ n: Int) -> String { n > 0 ? "+\(n)" : "0" }
}
