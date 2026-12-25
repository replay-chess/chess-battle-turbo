import Foundation
import Observation
import RCBoard
import RCChess
import RCData
import RCDesign

/// What `/join/{code}` shows: a function of the link and of who looks at it (port of `acceptPageState`,
/// packages/domain/src/play/challengeState.ts).
enum JoinState: Hashable {
    enum Reason: Hashable {
        case unknown
        /// A link of the first version of the site.
        case legacy
        case expired
    }

    case unavailable(Reason)
    /// The person's own link: back to its screen.
    case own
    /// Accepted. `game`: to watch.
    case started(game: String?)
    /// The person is one of the two players: open the game.
    case mine(game: String)
    case guest
    case paywall(PaywallReason)
    case ready

    init(_ challenge: Challenge, me: Me?, isMember: Bool, joined: String? = nil) {
        let isCreator = me != nil && me?.user.ref == challenge.creator.ref
        if let joined {
            self = .mine(game: joined)
        } else if isCreator {
            switch challenge.status {
            case .accepted: self = challenge.gameRef.map { .mine(game: $0) } ?? .unavailable(.unknown)
            case .open, .unavailable: self = .own
            default: self = .unavailable(challenge.status == .expired ? .expired : .unknown)
            }
        } else {
            switch challenge.status {
            case .accepted: self = .started(game: challenge.gameRef)
            case .open:
                self = me == nil ? .guest : isMember ? .ready : .paywall(me?.entitlement.paywallReason ?? .expired)
            case .expired: self = .unavailable(.expired)
            default: self = .unavailable(.unknown)
            }
        }
    }

    /// "ckabc…": links of the first version of the site carried the row's id.
    static func isLegacy(_ code: String) -> Bool { code.wholeMatch(of: /[cC][A-Za-z0-9]{20,31}/) != nil }

    var isDead: Bool { if case .unavailable = self { true } else { false } }
}

@MainActor @Observable
final class ChallengeAcceptModel {
    enum Phase: Hashable {
        case loading
        case failed(APIError)
        case missing(JoinState.Reason)
        case loaded(Challenge)
    }

    enum Accepting: Hashable { case no, joining, stillJoining }

    struct Problem: Hashable {
        var text: String
        /// The game that has to end first.
        var gameRef: String?
    }

    private(set) var phase = Phase.loading
    private(set) var accepting = Accepting.no
    private(set) var isDeclining = false
    private(set) var problem: Problem?
    private(set) var ratings: PlayHub.Ratings?

    let code: String
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let navigator: any Navigator
    @ObservationIgnored var toast: (String) -> Void = { _ in }

    init(_ code: String, services: AppServices, navigator: any Navigator) {
        self.code = code
        self.services = services
        self.navigator = navigator
        if JoinState.isLegacy(code) { phase = .missing(.legacy) }
    }

    var me: RCPlayer {
        let pool: RatingPool? = if case .loaded(let c) = phase { c.tc.preset?.pool } else { nil }
        return ownPlayer(services, pool: pool, ratings: ratings)
    }

    func state(_ challenge: Challenge) -> JoinState {
        JoinState(challenge, me: services.session.me, isMember: services.session.isMember)
    }

    func load() async {
        if case .missing(.legacy) = phase { return }
        if ratings == nil { ratings = await services.api.cached(.playHub())?.value.ratings }
        do {
            let challenge = try await services.api.value(APIRequest.challenge(code).reloading())
            phase = .loaded(challenge)
            if case .mine(let game) = state(challenge) { navigator.replace(.game(ref: game)) }
        } catch {
            switch error.status {
            case 400, 404, 410: phase = .missing(.unknown)
            default:
                if case .loaded = phase { return }
                if error.code != .cancelled { phase = .failed(error) }
            }
        }
    }

    // MARK: Buttons

    func accept() {
        guard accepting == .no, case .loaded(let challenge) = phase else { return }
        accepting = .joining
        problem = nil
        Task {
            defer { accepting = .no }
            do throws(APIError) {
                let accepted = try await join()
                if challenge.rated, !accepted.rated { toast(ChallengeCopy.pairCap) }
                navigator.replace(.game(ref: accepted.gameRef))
            } catch {
                await refused(error, challenge)
            }
        }
    }

    /// One more try by itself after a lost connection: the server answers the second one with the same game.
    private func join() async throws(APIError) -> ChallengeAccepted {
        do {
            return try await services.api.value(.acceptChallenge(code))
        } catch {
            guard error.isTransient, error.code != .offline else { throw error }
            accepting = .stillJoining
            try? await Task.sleep(for: .seconds(1))
            return try await services.api.value(.acceptChallenge(code))
        }
    }

    private func refused(_ error: APIError, _ challenge: Challenge) async {
        if error.reason == "already_in_game" {
            let game = error.details?["gameRef"]?.stringValue
            problem = game == nil
                ? Problem(text: ChallengeCopy.creatorBusy(challenge.creator.displayName))
                : Problem(text: HubCopy.liveGameFirst, gameRef: game)
        } else if let status = error.status, [402, 404, 409, 410].contains(status) {
            // The link or the membership changed: show what is true now.
            if status == 402 { try? await services.session.refresh() }
            await load()
            // The link looks as before: say at least that the tap did not work.
            if case .loaded(let now) = phase, state(now) == .ready { problem = Problem(text: "Couldn’t accept. Try again.") }
        } else {
            problem = Problem(text: error.isConnectivity ? "Couldn’t accept. Check your connection and try again." : "Couldn’t accept. Try again.")
        }
    }

    func decline() {
        guard !isDeclining, accepting == .no else { return }
        isDeclining = true
        Task {
            defer { isDeclining = false }
            do throws(APIError) {
                _ = try await services.api.value(APIRequest<NoContent>.declineChallenge(code))
                toast(ChallengeCopy.declinedToast)
                navigator.pop()
            } catch {
                if error.status == 404 || error.status == 409 || error.status == 410 { return await load() }
                problem = Problem(text: "Couldn’t decline. Try again.")
            }
        }
    }

    func open(_ route: AppRoute) { navigator.push(route) }
    func openPaywall(_ reason: PaywallReason) { navigator.showPaywall(reason) }
    func openHub() { navigator.push(.play()) }
    func report(_ c: Challenge) { navigator.present(.report(.player(ref: c.creator.ref, name: c.creator.displayName, username: c.creator.username))) }
}
