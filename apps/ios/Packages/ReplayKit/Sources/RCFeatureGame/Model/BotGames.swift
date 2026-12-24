import Foundation
import Observation
import RCChess
import RCData
import RCRealtime

/// The games of one person against the engine: their journals on this device and the ends that the server has yet to hear
/// of. A game that a person without a membership plays is only here; its ref starts with `devicePrefix`.
@MainActor
@Observable
final class BotGames {
    static let folder = "bot-games"
    static let devicePrefix = "device-"

    /// What the server said about finished games, for the card.
    private(set) var completed: [String: GameCompleted] = [:]
    @ObservationIgnored let store: BotGameFiles
    @ObservationIgnored private(set) var outbox: BotGameOutbox!
    @ObservationIgnored private let api: any APIClientProtocol
    @ObservationIgnored private let engine: any EngineProtocol

    init(api: any APIClientProtocol, engine: any EngineProtocol, folder: URL, time: BotGameTime = .device) {
        self.api = api
        self.engine = engine
        store = BotGameFiles(folder: folder)
        outbox = BotGameOutbox(store: store, time: time) { [weak self] ref, end in
            await self?.deliver(end, of: ref) ?? .failed
        }
    }

    // MARK: One for each person

    private static var open: (person: String, services: ObjectIdentifier, games: BotGames)?

    /// Nil while nobody is signed in.
    static func of(_ services: AppServices) -> BotGames? {
        guard let person = services.session.me?.user.ref else { return nil }
        let id = ObjectIdentifier(services)
        if let open, open.person == person, open.services == id { return open.games }
        let games = BotGames(api: services.api, engine: services.engine, folder: services.files.folder(folder, of: person))
        open = (person, id, games)
        return games
    }

    // MARK: Games

    static func isOnDeviceOnly(_ ref: String) -> Bool { ref.hasPrefix(devicePrefix) }

    func deviceGame(_ ref: String) -> BotGameSnapshot? { store.journal(ref)?.deviceGame }

    /// Starts a game that stays on this device.
    func create(startFEN: String, human: Side, botElo: Int?, clock: ClockSetting?) -> String {
        let ref = Self.devicePrefix + UUID().uuidString.lowercased()
        let now = BotGameTime.device.now()
        let game = BotGameSnapshot(ref: ref, startFEN: startFEN, human: human, botElo: botElo, clock: clock, isOnServer: false)
        store.save(BotGameJournal(rev: 0, moves: [], clocksMs: [], startedAt: now, updatedAt: now, deviceGame: game), for: ref)
        return ref
    }

    var services: BotGameServices {
        BotGameServices(
            engine: engine, outbox: outbox,
            checkpoint: { [api] ref, checkpoint in _ = try? await api.send(.checkpoint(ref, GameCheckpoint(checkpoint))) },
            fetch: { [api] ref in
                let detail: GameDetail<GameState>? = try? await api.value(.game(ref).reloading())
                return detail.flatMap(BotGameSnapshot.init)
            })
    }

    private func deliver(_ end: BotGameCompletion, of ref: String) async -> BotGameDelivery {
        do {
            completed[ref] = try await api.value(.completeGame(ref, GameCompletion(end)))
            return .saved
        } catch {
            return BotGameDelivery(status: error.status)
        }
    }
}

// MARK: - Between the engine's types and the server's

extension GameAssists {
    init(_ a: BotAssists) { self.init(hints: a.hints, undos: a.undos) }
}

extension GameCheckpoint {
    init(_ c: BotGameCheckpoint) {
        self.init(rev: c.rev, moves: c.moves, clocksMs: c.clocksMs, assists: GameAssists(c.assists))
    }
}

extension GameCompletion {
    init(_ c: BotGameCompletion) {
        let result: Result =
            switch c.result {
            case .white: .white
            case .black: .black
            case .draw: .draw
            case .aborted: .aborted
            }
        self.init(
            rev: c.rev, moves: c.moves, clocksMs: c.clocksMs, result: result, method: c.method, assists: GameAssists(c.assists),
            endedAtClient: c.endedAtClient, finalClocksMs: c.finalClocksMs.map { BySide(w: $0.w, b: $0.b) })
    }
}

extension BotGameSnapshot {
    /// Nil for a game that is not the reader's own against the engine.
    init?(_ detail: GameDetail<GameState>) {
        let state = detail.snapshot.state
        guard state.mode == .bot, let me = state.mySide else { return nil }
        let end: LocalGameEnd? =
            state.phase != .ended
            ? nil
            : LocalGameEnd(
                winner: state.result?.winner, method: state.result?.method ?? .aborted, ply: state.result?.ply ?? state.absolutePly,
                at: state.result?.endedAt ?? detail.snapshot.updatedAt, abortedBy: state.result?.abortedBy?.side)
        self.init(
            ref: state.ref, startFEN: state.startFen, human: me, botElo: state.bot?.elo, clock: state.tc?.setting, rev: detail.snapshot.rev,
            moves: state.moveList, clocksAfterMoves: state.clocksMs, remaining: state.tc == nil ? nil : state.clocks.stopped(at: state.serverNow),
            study: state.phase == .study ? state.study.map { max(0, $0.endsAt - state.serverNow) } : nil, end: end,
            isLegend: detail.snapshot.legend != nil)
    }
}

extension AbortedBy {
    var side: Side? { self == .white ? .white : self == .black ? .black : nil }
    init(_ side: Side) { self = side == .white ? .white : .black }
}
