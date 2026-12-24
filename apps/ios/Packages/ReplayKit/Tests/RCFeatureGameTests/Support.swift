import Foundation
import RCChess
import RCData
import RCRealtime
import RCTestSupport

@testable import RCFeatureGame

/// Plays the given replies, then the first legal move.
actor ScriptedEngine: EngineProtocol {
    private var replies: [String]
    private let best: String

    init(replies: [String] = [], best: String = "g1f3") {
        self.replies = replies
        self.best = best
    }

    func newGame() async {}
    nonisolated func stop() {}

    func search(_ search: EngineSearch) async throws -> [EngineLine] {
        let first = try? ChessRules.replay(startFEN: search.startFEN, moves: search.moves).chess.legalUCIMoves.first?.uci
        let uci = search.nodes == nil ? best : replies.isEmpty ? first ?? "" : replies.removeFirst()
        return [EngineLine(uci: uci, score: .centipawns(0), depth: 1)]
    }
}

@MainActor
func until(_ isTrue: () -> Bool) async -> Bool {
    let end = ContinuousClock.now + .seconds(60)
    while !isTrue() {
        if ContinuousClock.now > end { return false }
        try? await Task.sleep(for: .milliseconds(10))
    }
    return true
}

func temporaryFolder() -> URL { URL.temporaryDirectory.appending(path: "game-tests-\(UUID().uuidString)") }

/// A game of the fixtures, as the server sends it.
func fixture(_ ref: String) throws -> GameDetail<GameState> {
    struct File: Decodable {
        struct Body: Decodable { var data: GameDetail<GameState> }
        var body: Body
    }
    let data = try RepoFiles.data("packages/native-fixtures/scenarios/member-default/GET_api_games_\(ref).json")
    return try JSONDecoder.rc().decode(File.self, from: data).body.data
}

/// A blitz game between two people, White's seat ours.
func liveState(_ moves: [String] = [], phase: RCRealtime.GamePhase = .playing, me: Side? = .white, _ change: (inout GameState) -> Void = { _ in }) -> GameState {
    let replay = try! ChessRules.replay(startFEN: FEN.initial, moves: moves)
    var state = GameState(
        ref: "c00000000000000000000001", serverNow: 1_000_000, mode: .online, rated: true, timeClass: .blitz,
        tc: .init(initialMs: 300_000, incrementMs: 3_000, label: "5+3"), header: .init(left: "", right: "Blitz 5+3 · rated"),
        startFen: FEN.initial, startPly: 0, moves: ChessRules.joinMoves(moves), fen: replay.chess.fen, turn: replay.chess.turn,
        inCheck: replay.chess.isCheck, phase: phase, clocks: Clocks(white: 200_000, black: 190_000, run: replay.chess.turn, at: 1_000_000),
        players: BySide(
            w: GamePlayer(ref: "u1", displayName: "knightowl_88", initials: "KN", rating: 1184),
            b: GamePlayer(ref: "u2", displayName: "vera_b", initials: "VB", rating: 1206)),
        you: .init(role: me == nil ? .spectator : .player, color: me))
    change(&state)
    return state
}

func clientGame(_ state: GameState) -> ClientGame { ClientGame(state, joined: true, connection: .live, now: 1_000_000) }
