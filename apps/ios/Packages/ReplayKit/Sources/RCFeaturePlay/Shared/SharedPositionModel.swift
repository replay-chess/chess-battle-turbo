import Foundation
import Observation
import RCBoard
import RCChess
import RCData
import RCDesign
import RCRealtime

/// A position somebody shared (docs/native/analysis/10 §6.1). It opens without an account.
@MainActor @Observable
final class SharedPositionModel {
    enum Phase: Hashable {
        case loading
        case failed(APIError)
        case missing
        case loaded(SharedPosition)
    }

    enum Viewer: Hashable {
        case guest
        case paywall(PaywallReason)
        case member
    }

    enum Action: Hashable { case challenge, bot, stopSharing }

    private(set) var phase = Phase.loading
    private(set) var running: Action?
    private(set) var problem: String?
    private(set) var waitUntil: Date?
    /// The game that has to end first.
    private(set) var liveGame: String?
    private(set) var justCopied = false
    private(set) var ratings: PlayHub.Ratings?
    private var refused: PaywallReason?

    let code: String
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private let navigator: any Navigator
    @ObservationIgnored private var keys = IntentKey()
    @ObservationIgnored var toast: (String) -> Void = { _ in }

    init(_ code: String, services: AppServices, navigator: any Navigator) {
        self.code = code
        self.services = services
        self.navigator = navigator
    }

    var url: URL { services.config.webURL("/s/\(code.lowercased())") }

    var viewer: Viewer {
        guard let me = services.session.me else { return .guest }
        if let refused { return .paywall(refused) }
        return services.session.isMember ? .member : .paywall(me.entitlement.paywallReason)
    }

    func isOwner(_ s: SharedPosition) -> Bool {
        guard let mine = services.session.me?.user.ref else { return false }
        return s.sharer?.ref == mine
    }

    func me(_ s: SharedPosition) -> RCPlayer { ownPlayer(services, pool: s.defaultTc.setting.speed.pool, ratings: ratings) }

    func load() async {
        refused = nil
        if ratings == nil { ratings = await services.api.cached(.playHub())?.value.ratings }
        do throws(APIError) {
            phase = .loaded(try await services.api.value(APIRequest.sharedPosition(code).reloading()))
        } catch {
            if error.status == 404 || error.status == 410 || error.status == 400 {
                phase = .missing
            } else if case .loaded = phase {
                return
            } else if error.code != .cancelled {
                phase = .failed(error)
            }
        }
    }

    // MARK: Playing

    static func challenge(_ s: SharedPosition) -> NewChallenge {
        let tc = TimeControl(rawValue: s.defaultTc.setting.label) ?? .m10i0
        return NewChallenge(start: .shared(code: s.code.lowercased()), tc: tc, color: .random, rated: false)
    }

    static func botGame(_ s: SharedPosition) -> NewGame {
        if let slug = s.positionSlug {
            return NewGame(start: .position(ref: slug), color: s.sideToMove == .white ? .white : .black, tc: s.defaultTc)
        }
        return NewGame(start: .shared(code: s.code.lowercased()), color: .auto, tc: s.defaultTc)
    }

    func challengeFriend(_ s: SharedPosition) {
        run(.challenge) { [self] () async throws(APIError) in
            let challenge = Self.challenge(s)
            let created = try await services.api.value(.createChallenge(challenge, key: keys.key(for: challenge)))
            await services.api.keep(created.challenge, as: .challenge(created.code))
            ChallengeLinks.shared.remember(created, opponent: nil)
            navigator.push(.challenge(code: created.code))
        }
    }

    func playBot(_ s: SharedPosition) {
        run(.bot) { [self] () async throws(APIError) in
            let game = Self.botGame(s)
            let created: CreatedGame<GameState> = try await services.api.value(.createGame(game, key: keys.key(for: game)))
            navigator.push(.game(ref: created.game.state.ref))
        }
    }

    private func run(_ action: Action, _ work: @escaping @MainActor () async throws(APIError) -> Void) {
        guard running == nil else { return }
        running = action
        problem = nil
        liveGame = nil
        Task {
            defer { running = nil }
            do throws(APIError) {
                try await work()
                keys.finish()
            } catch {
                failed(error)
            }
        }
    }

    private func failed(_ error: APIError) {
        if error.code == .cancelled { return }
        if let reason = error.paywallReason {
            refused = reason
        } else if error.reason == "already_in_game", let ref = error.details?["gameRef"]?.stringValue {
            liveGame = ref
        } else if error.status == 404 || error.status == 410 {
            Task { await load() }
        } else if error.status == 429, error.details?["window"]?.stringValue != "day" {
            let end = services.clock.now.addingTimeInterval((error.retryAfter ?? .seconds(30)).inSeconds)
            waitUntil = end
            Task {
                try? await Task.sleep(for: error.retryAfter ?? .seconds(30))
                if waitUntil == end { waitUntil = nil }
            }
        } else if error.status == 429 {
            problem = HubCopy.dailyCap
        } else {
            problem = error.isConnectivity
                ? "Couldn’t create the game. Check your connection and try again." : "Couldn’t create the game. Try again."
        }
    }

    // MARK: The owner

    func copied() {
        justCopied = true
        services.haptics.play(.valueStep)
        announce("Link copied to the clipboard.")
        Task {
            try? await Task.sleep(for: .seconds(2))
            justCopied = false
        }
    }

    func stopSharing() {
        guard running == nil else { return }
        running = .stopSharing
        problem = nil
        Task {
            defer { running = nil }
            do throws(APIError) {
                _ = try await services.api.value(APIRequest<NoContent>.deleteSharedPosition(code))
                toast("Link stopped working.")
                phase = .missing
            } catch {
                if error.status == 404 || error.status == 410 { return phase = .missing }
                problem = "Couldn’t stop sharing. The link still works; try again."
            }
        }
    }

    // MARK: Elsewhere

    func open(_ route: AppRoute) { navigator.push(route) }
    func report() { navigator.present(.report(.sharedPosition(code: code.lowercased()))) }
    func openPaywall(_ reason: PaywallReason) { navigator.showPaywall(reason) }
}

/// The words of a shared position (docs/native/analysis/10 Appendix B.4).
enum SharedPositionCopy {
    static let untitled = "A Shared Position"
    static let explain = "Play it out from this exact position against a friend or the bot."
    static let guest = "Members play shared positions against a friend or the bot. Sign in to play this one."

    static func overline(_ s: SharedPosition, isOwner: Bool) -> String {
        if isOwner { return "Shared by you" }
        let name = s.sharer?.displayName ?? "a ReplayChess player"
        if s.title?.localizedCaseInsensitiveContains(name) == true { return "Shared position" }
        return "Shared position · from \(name)"
    }

    /// At most six: the side to move, where the game was played, the themes.
    static func tags(_ s: SharedPosition) -> [String] {
        let side = s.sideToMove.toMove
        let extra = (s.subtitle ?? "").components(separatedBy: " · ").map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && $0.lowercased() != side.lowercased() }.joined(separator: " · ")
        let themes = s.themes.map { $0.replacing(/[-_]+/, with: " ") }
        return Array(([side] + (extra.isEmpty ? [] : [extra]) + themes).prefix(6))
    }

    static func board(_ s: SharedPosition) -> String {
        [s.title, s.subtitle, "\(s.sideToMove.toMove)."].compactMap(\.self).joined(separator: ". ").replacing("..", with: ".")
    }
}
