import Foundation
import Observation
import RCChess
import RCData
import RCRealtime

/// Finds the game of a route: on the server, or on this device.
@MainActor
@Observable
final class GameLoader {
    enum Phase {
        case loading
        case open(GameStage)
        /// It does not exist, or it is somebody else's.
        case missing
        /// A game that was only on this phone, and is over.
        case gone
        case needsMembership(PaywallReason)
        case failed(APIError)
    }

    private(set) var phase = Phase.loading
    let ref: String
    @ObservationIgnored private let services: AppServices
    @ObservationIgnored private var search: Task<Void, Never>?

    init(ref: String, services: AppServices) {
        self.ref = ref
        self.services = services
    }

    var stage: GameStage? { if case .open(let stage) = phase { stage } else { nil } }

    /// Whoever asks while the game is on its way waits with the first: two answers would be two games on one screen.
    func load() async {
        guard stage == nil else { return }
        let running = search ?? Task { await find() }
        search = running
        await running.value
        search = nil
    }

    private func find() async {
        let games = BotGames.of(services)
        if BotGames.isOnDeviceOnly(ref) {
            guard let games, let game = games.deviceGame(ref),
                let stage = GameStage(device: game, detail: nil, games: games, services: services)
            else {
                phase = .gone
                return
            }
            phase = .open(stage)
            return
        }
        var request: APIRequest<GameDetail<GameState>> = .game(ref)
        request.keepsCopy = true
        do {
            open(try await services.api.value(request), games)
        } catch {
            // A game against the engine goes on without a connection.
            if error.isTransient, let kept = await services.api.cached(request)?.value, BotGameSnapshot(kept) != nil {
                open(kept, games)
            } else if let reason = error.paywallReason {
                phase = .needsMembership(reason)
            } else if error.status == 404 || error.status == 403 {
                phase = .missing
            } else {
                phase = .failed(error)
            }
        }
    }

    private func open(_ detail: GameDetail<GameState>, _ games: BotGames?) {
        if let games, let game = BotGameSnapshot(detail) {
            // Moves that no engine can follow would leave an empty screen.
            phase = GameStage(device: game, detail: detail, games: games, services: services).map { .open($0) } ?? .missing
        } else {
            phase = .open(GameStage(live: detail, services: services))
        }
    }
}
