import Foundation
import RCChess
import RCData
import Testing

@testable import RCRealtime

private struct LocalServer: Decodable, Sendable {
    struct Person: Decodable, Sendable {
        var ref: String
        var token: String
    }
    var socket: URL
    var control: URL
    var white: Person
    var black: Person
    var games: [String]
    /// White may see the presence of black.
    var ticket: String
}

private let local = ProcessInfo.processInfo.environment["RC_LOCAL_SERVER"].flatMap { try? JSONDecoder().decode(LocalServer.self, from: Data($0.utf8)) }

/// Two clients on the real socket server, which `Tests/Vectors/realtime/local-check.mts` starts in memory.
@MainActor
@Suite("The real server, on this Mac", .enabled(if: local != nil), .serialized, .timeLimit(.minutes(2)))
struct LocalServerTests {
    private struct Tokens: SocketTokenSource {
        let token: String
        func fetch() async -> SocketTokenAnswer { .token(SocketToken(token: token, expiresAt: Date().timeIntervalSince1970 + 3_600)) }
    }

    /// A device of one of the two.
    @MainActor
    private final class Device {
        let connection: RealtimeConnection
        var live: LiveGameController!
        var outcomes: [LiveGameController.Outcome] = []
        var hellos = 0
        var resyncs = 0
        private var subscription: RealtimeSubscription?

        init(_ person: LocalServer.Person) {
            connection = RealtimeConnection(
                url: local!.socket, build: "ios-1.0.0(1)", tokens: Tokens(token: person.token), network: SystemNetworkPath())
            subscription = connection.on([RealtimeEvent.hello, RealtimeEvent.resync]) { [weak self] in
                if $0.name == RealtimeEvent.hello { self?.hellos += 1 } else { self?.resyncs += 1 }
            }
        }

        /// Opens a game. The app has the first snapshot from the API; here the server gives it.
        func open(_ ref: String) async throws {
            let hold = connection.hold(.game)
            defer { hold.release() }
            let state = try await snapshot(ref)
            live = LiveGameController(state, pairCapped: false, realtime: connection) { [unowned self] in try await snapshot(ref) }
            live.onOutcome = { [unowned self] in outcomes.append($0) }
            live.attach()
            try await until("joined") { live.game.joined }
        }

        private func snapshot(_ ref: String) async throws -> GameState {
            try await until("connected") { connection.status == .live }
            guard case .ok(let body) = try await connection.command("game:join", ["ref": .string(ref)]) else { throw RealtimeError.notConnected }
            return try #require(body["state"]).decode(GameState.self)
        }

        var state: GameState { live.game.state }
    }

    private static func until(_ what: String, seconds: Double = 12, _ condition: () -> Bool) async throws {
        let end = ContinuousClock.now + .seconds(seconds)
        while !condition(), ContinuousClock.now < end { try await Task.sleep(for: .milliseconds(5)) }
        try #require(condition(), "\(what)")
    }

    private func until(_ what: String, seconds: Double = 12, _ condition: () -> Bool) async throws {
        try await Self.until(what, seconds: seconds, condition)
    }

    private func control(_ path: String) async throws {
        _ = try await URLSession.shared.data(from: URL(string: local!.control.absoluteString + path)!)
    }

    private func pair(_ game: Int) async throws -> (w: Device, b: Device) {
        let server = try #require(local)
        let (w, b) = (Device(server.white), Device(server.black))
        try await w.open(server.games[game])
        try await b.open(server.games[game])
        try await until("the first move") { w.state.phase == .firstMove && b.state.phase == .firstMove }
        return (w, b)
    }

    private func play(_ mover: Device, _ uci: String, seenBy other: Device) async throws {
        // The phase of the first moves changes in a message of its own, just after the move.
        try await until("the turn for \(uci)") { mover.live.view.board.input == .move }
        mover.live.move(uci)
        try await until("\(uci) arrives") { other.state.moveList.last == uci && mover.live.game.pending == nil }
        #expect(mover.state.fen == other.state.fen)
    }

    @Test("a whole game with a premove, and the rematch") func wholeGame() async throws {
        let (w, b) = try await pair(0)
        #expect(w.live.view.board.input == .move && b.live.view.board.input != .move)
        try await play(w, "f2f3", seenBy: b)
        try await play(b, "e7e5", seenBy: w)
        try await until("the clocks run") { w.state.phase == .playing && b.state.phase == .playing }
        #expect(w.live.view.primary == .yourMove)
        #expect(b.live.view.primary == .theirMove)
        b.live.premove("d8h4")
        #expect(b.live.view.modifiers.contains(.premove))
        w.live.move("g2g4")
        try await until("the premove mates") { w.state.phase == .ended && b.state.phase == .ended }
        #expect(w.state.moveList == ["f2f3", "e7e5", "g2g4", "d8h4"])
        #expect(w.live.view.primary == .overCheckmateLoss)
        #expect(b.live.view.primary == .overCheckmateWin)
        try await until("the ends are told") { w.outcomes.contains(.ended) && b.outcomes.contains(.ended) }

        w.live.offerRematch()
        try await until("the offer arrives") { b.live.view.primary == .overRematchReceived }
        #expect(w.live.view.primary == .overRematchSent)
        b.live.answerRematch(accept: true)
        func next(_ d: Device) -> String? { d.outcomes.compactMap { if case .open(let ref) = $0 { ref } else { nil } }.first }
        try await until("the next game") { next(w) != nil && next(b) != nil }
        #expect(next(w) == next(b))
        w.live.detach()
        b.live.detach()
        try await until("both are gone") { w.connection.status == .idle && b.connection.status == .idle }
    }

    @Test("a broken link in a game, a player who leaves and comes back, a second device") func links() async throws {
        let (w, b) = try await pair(1)
        try await play(w, "e2e4", seenBy: b)

        // The link breaks. The client comes back by itself. Nothing was missed, so nothing is loaded again.
        try await control("/drop?user=\(local!.black.ref)")
        w.live.move("a2a3")  // not its turn: ignored
        try await until("back") { b.hellos == 2 && b.live.game.connection == .live && b.live.game.disconnectedAt == nil }
        #expect(b.resyncs == 0)
        try await play(b, "e7e5", seenBy: w)

        // The screen closes and opens again.
        b.live.detach()
        try await until("white sees it") { w.live.view.modifiers.contains(.opponentDisconnected) || !w.state.players.b.online }
        try await play(w, "g1f3", seenBy: w)
        b.live.attach()
        try await until("black is back") { b.state.moveList.last == "g1f3" && w.state.players.b.online }

        // A second device of white shows the same game, and what one does the other knows.
        let second = Device(local!.white)
        try await second.open(local!.games[1])
        #expect(second.state.fen == w.state.fen)
        #expect(second.state.mySide == .white)
        try await play(b, "b8c6", seenBy: second)
        second.live.move("f1b5")
        try await until("everywhere") { [w, b, second].allSatisfy { $0.state.moveList.last == "f1b5" } }
        second.live.resign()
        try await until("the end") { [w, b, second].allSatisfy { $0.state.phase == .ended } }
        #expect(w.live.view.primary == .overResignLoss)
        #expect(b.live.view.primary == .overResignWin)
        for d in [w, b, second] { d.live.detach() }
    }

    @Test("clocks agree, a draw is offered, declined and agreed") func draw() async throws {
        let (w, b) = try await pair(2)
        try await play(w, "d2d4", seenBy: b)
        try await play(b, "d7d5", seenBy: w)
        try await play(w, "c2c4", seenBy: b)
        try await until("the clocks run") { w.state.phase == .playing && b.state.phase == .playing }
        try await Task.sleep(for: .milliseconds(400))
        let left = [w, b].map { $0.state.clocks.remaining(.black, at: $0.live.serverNow) }
        #expect(abs(left[0] - left[1]) < 150, "\(left)")
        #expect(left[1] < 300_000 - 350)
        w.live.offerDraw()
        try await until("the offer") { b.state.drawOffer != nil }
        #expect(w.live.view.primary == .drawSent && b.live.view.primary == .drawReceived)
        b.live.answerDraw(accept: false)
        try await until("the answer") { w.state.drawOffer == nil }
        try await play(b, "e7e6", seenBy: w)
        b.live.offerDraw()
        try await until("the second offer") { w.state.drawOffer != nil }
        w.live.answerDraw(accept: true)
        try await until("agreed") { w.state.phase == .ended && b.state.phase == .ended }
        #expect(w.live.view.primary == .overAgreement && b.live.view.primary == .overAgreement)
        w.live.detach()
        b.live.detach()
    }

    @Test("who is online, with a real ticket, and a restart of the server") func presenceAndRestart() async throws {
        let server = try #require(local)
        let (w, b) = (Device(server.white), Device(server.black))
        let watch = PresenceWatch(of: server.black.ref, ticket: server.ticket, realtime: w.connection) { nil }
        watch.attach()
        try await until("an answer") { watch.presence != nil }
        let hold = b.connection.hold(.user)
        try await until("black is online") { b.hellos == 1 && watch.presence?.online == true }

        try await control("/restart")
        try await until("both are back", seconds: 20) { w.hellos == 2 && b.hellos == 2 }
        #expect(w.resyncs == 1 && b.resyncs == 1)
        try await until("the watch goes on") { watch.presence?.online == true }
        hold.release()
        watch.detach()
        try await until("closed") { w.connection.status == .idle }
    }
}
