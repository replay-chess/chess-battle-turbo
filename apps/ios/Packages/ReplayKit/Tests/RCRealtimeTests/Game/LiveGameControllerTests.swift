import RCChess
import RCData
import Testing

@testable import RCRealtime

/// Port of apps/web/features/game/live/useGameSocket.test.ts, on the real connection.
@MainActor
@Suite("The live game")
struct LiveGameControllerTests {
    /// The state the game of a fixture script starts with.
    static func state(_ script: String) throws -> GameState {
        let steps = try #require(try Scripts.all().first { $0.name == script }).steps
        for case .ack(let body) in steps.map(\.step) where body["state"] != nil {
            return try body["state"]!.decode(GameState.self)
        }
        throw RealtimeError.notConnected
    }

    @MainActor
    final class Game {
        let rig = Rig()
        let live: LiveGameController
        var outcomes: [LiveGameController.Outcome] = []
        var reloaded = 0
        /// Answers by command name, before the usual ones.
        var answers: [String: JSONValue] = [:]
        let state: GameState

        init(_ state: GameState, pairCapped: Bool = false) throws {
            self.state = state
            var reload: () async throws -> GameState = { throw RealtimeError.timedOut }
            live = LiveGameController(state, pairCapped: pairCapped, realtime: rig.connection) { try await reload() }
            reload = { [unowned self] in
                reloaded += 1
                throw RealtimeError.timedOut
            }
            let json = try JSONValue(encoding: state)
            rig.server.answer = { [unowned self] c in
                answers[c.name] ?? (["game:join", "game:sync"].contains(c.name)
                    ? ["ok": true, "role": "player", "color": "w", "state": json] : ["ok": true])
            }
            live.onOutcome = { [unowned self] in outcomes.append($0) }
        }

        func join() async {
            live.attach()
            await settle()
        }

        func emit(_ name: String, seq: Int, _ fields: [String: JSONValue] = [:], ref: String? = nil) async {
            rig.server.emit(name, .object(fields.merging(["seq": .int(Int64(seq)), "ref": .string(ref ?? state.ref)]) { $1 }))
            await settle()
        }

        var legalMove: String { try! Chess(fen: live.game.state.fen).legalMoves[0].uci }
    }

    private func game(_ change: (inout GameState) -> Void = { _ in }) throws -> Game {
        var state = try Self.state("live-middlegame")
        change(&state)
        return try Game(state)
    }

    @Test("joins with the last number it has seen, replaces the snapshot, and says goodbye")
    func attach() async throws {
        let g = try game()
        #expect(!g.live.game.joined)
        #expect(g.live.view.primary == .loading)
        await g.join()
        #expect(g.rig.sent("game:join") == [["ref": .string(g.state.ref), "lastSeq": .int(Int64(g.state.seq))]])
        #expect(g.live.game.joined)
        #expect(g.live.view.primary == .yourMove)
        g.live.attach()  // twice is harmless
        await settle()
        #expect(g.rig.sent("game:join").count == 1)
        g.live.detach()
        await settle()
        #expect(g.rig.sent("game:leave") == [["ref": .string(g.state.ref)]])
        #expect(g.rig.connection.status == .idle)
    }

    @Test("a move is on the board at once and goes out with the plies before it and a short name")
    func move() async throws {
        let g = try game()
        await g.join()
        let uci = g.legalMove
        g.live.move(uci)
        #expect(g.live.game.state.moveList.last == uci)
        #expect(g.live.game.pending?.uci == uci)
        await settle()
        let sent = try #require(g.rig.sent("game:move").first)
        #expect(sent["ply"]?.intValue == g.state.absolutePly)
        #expect(sent["uci"]?.stringValue == uci)
        #expect(sent["premove"]?.boolValue == false)
        #expect(sent["clientMoveId"]?.stringValue?.wholeMatch(of: /[A-Za-z0-9_-]{1,16}/) != nil)
        #expect(g.live.game.pending == nil)
        g.live.detach()
    }

    @Test("names of moves are short and never the same") func moveNames() {
        let names = (0..<2_000).map { _ in ClientMoveID.next() }
        #expect(Set(names).count == names.count)
        #expect(names.allSatisfy { $0.wholeMatch(of: /[A-Za-z0-9_-]{1,16}/) != nil })
    }

    @Test("a move refused for its rate goes out again, and stays on the board") func rateLimit() async throws {
        let g = try game()
        await g.join()
        g.answers["game:move"] = ["ok": false, "code": "rate_limited", "retryAfterMs": 90]
        let uci = g.legalMove
        g.live.move(uci)
        await settle()
        #expect(g.live.game.pending?.uci == uci)
        await g.rig.time.advance(89)
        #expect(g.rig.sent("game:move").count == 1)
        g.answers["game:move"] = ["ok": true, "seq": .int(Int64(g.state.seq + 1)), "ply": .int(Int64(g.state.absolutePly + 1))]
        await g.rig.time.advance(1)
        let sent = g.rig.sent("game:move")
        #expect(sent.count == 2)
        #expect(sent.first == sent.last)
        #expect(g.live.game.pending == nil)
        #expect(g.live.game.state.moveList.last == uci)
        g.live.detach()
    }

    @Test("after three more refusals the server's state decides") func rateLimitEnds() async throws {
        let g = try game()
        await g.join()
        g.answers["game:move"] = ["ok": false, "code": "rate_limited", "retryAfterMs": 60_000]
        g.live.move(g.legalMove)
        await g.rig.time.advance(3_000)
        #expect(g.rig.sent("game:move").count == 4)
        #expect(g.live.game.pending == nil)
        #expect(g.live.game.state.moves == g.state.moves)
        #expect(g.rig.sent("game:sync").count == 1)
        g.live.detach()
    }

    @Test("events of another game change nothing; a gap asks for one snapshot") func gap() async throws {
        let g = try game()
        await g.join()
        let before = g.live.game
        await g.emit("draw:offered", seq: g.state.seq + 1, ["by": "b"], ref: "cother000000000000000000001")
        #expect(g.live.game == before)
        await g.emit("draw:offered", seq: g.state.seq + 5, ["by": "b"])
        #expect(g.rig.sent("game:sync").count == 1)
        g.live.detach()
    }

    @Test("three failed snapshots are a server error; Reload Game then asks over HTTP") func serverError() async throws {
        let g = try game()
        await g.join()
        g.answers["game:sync"] = ["ok": false, "code": "internal"]
        for _ in 0..<3 { await g.live.reload() }
        #expect(g.live.game.serverError)
        #expect(g.live.view.primary == .serverError)
        #expect(g.reloaded == 3)
        g.live.detach()
    }

    @Test("Reload Game with a snapshot over HTTP starts again") func reload() async throws {
        let state = try Self.state("live-middlegame")
        let rig = Rig()
        let live = LiveGameController(state, realtime: rig.connection) { state }
        let json = try JSONValue(encoding: state)
        rig.server.answer = { $0.name == "game:join" ? ["ok": true, "state": json] : ["ok": false, "code": "internal"] }
        live.attach()
        await settle()
        for _ in 0..<3 { live.act(.syncFailed) }
        #expect(live.view.primary == .serverError)
        await live.reload()
        await settle()
        #expect(live.view.primary == .yourMove)
        #expect(rig.sent("game:join").count == 2)
        live.detach()
    }

    @Test("a game that is gone, and a game only members may watch", arguments: [
        ("not_found", LiveGameController.JoinProblem.notFound), ("forbidden", .notFound), ("not_member", .notMember),
    ])
    func joinProblem(_ code: String, _ problem: LiveGameController.JoinProblem) async throws {
        let g = try game()
        g.answers["game:join"] = ["ok": false, "code": .string(code)]
        await g.join()
        #expect(g.live.joinProblem == problem)
        await g.rig.time.advance(20_000)
        #expect(g.rig.sent("game:join").count == 1)
        g.live.detach()
    }

    @Test("a spectator watches with another command and cannot move") func spectator() async throws {
        let g = try game { $0.you = .init(role: .spectator, color: nil) }
        await g.join()
        #expect(g.rig.sent("spectate:join").count == 1)
        #expect(g.rig.sent("game:join").isEmpty)
        g.live.move(g.legalMove)
        await settle()
        #expect(g.rig.sent("game:move").isEmpty)
        #expect(!g.live.game.isPlayingNow)
        g.live.detach()
    }

    @Test("the connection shows in the game") func connection() async throws {
        let g = try game()
        await g.join()
        g.rig.server.door = .broken
        g.rig.server.drop()
        await settle()
        #expect(g.live.view.primary == .reconnecting)
        #expect(g.live.view.zone == .reconnect)
        // One move waits for the connection.
        let uci = g.legalMove
        g.live.move(uci)
        #expect(g.live.game.outbox?.uci == uci)
        g.rig.server.door = .open
        await g.rig.time.advance(5_000)
        #expect(g.live.game.connection == .live)
        #expect(g.rig.sent("game:move").map { $0["uci"]?.stringValue } == [uci])
        #expect(g.live.game.toast?.code == .reconnected)
        g.live.detach()
    }

    // MARK: Optimistic commands

    @Test("a draw offer shows before the answer; the cooldown takes it back") func drawCooldown() async throws {
        let g = try game()
        await g.join()
        g.answers["draw:offer"] = ["ok": false, "code": "draw_cooldown", "canOfferAtPly": .int(Int64(g.state.absolutePly + 4))]
        g.live.offerDraw()
        #expect(g.live.view.primary == .drawSent)
        #expect(g.live.view.draw.sent)
        await settle()
        #expect(g.live.game.state.drawOffer == nil)
        #expect(g.live.game.toast?.code == .drawCooldown)
        #expect(g.live.view.draw.disabled)
        g.live.detach()
    }

    @Test("a lost answer takes it back too, and asks for one snapshot") func lostAnswer() async throws {
        let g = try game()
        await g.join()
        g.rig.server.unanswered = ["draw:offer"]
        g.live.offerDraw()
        await g.rig.time.advance(4_999)
        #expect(g.live.game.state.drawOffer != nil)
        await g.rig.time.advance(1)
        #expect(g.live.game.state.drawOffer == nil)
        #expect(g.rig.sent("game:sync").count == 1)
        g.live.detach()
    }

    @Test("a command that fails with the connection counts no failed snapshot") func lostWithConnection() async throws {
        let g = try game()
        await g.join()
        g.rig.server.unanswered = ["draw:offer"]
        g.live.offerDraw()
        await settle()
        g.rig.server.drop()
        await settle()
        #expect(g.live.game.state.drawOffer == nil)
        #expect(g.live.game.syncFailures == 0)
        #expect(g.rig.sent("game:sync").isEmpty)
        g.live.detach()
    }

    // MARK: Joining again

    @Test("a join the server never answers is tried again until it answers") func rejoin() async throws {
        let g = try game()
        await g.join()
        g.rig.server.unanswered = ["game:join"]
        g.rig.server.drop()
        await g.rig.time.advance(500)
        #expect(g.rig.sent("game:join").count == 2)
        await g.rig.time.advance(14_999)  // a restarted server holds joins for a while
        #expect(g.live.game.syncFailures == 0)
        await g.rig.time.advance(1)
        #expect(g.live.game.syncFailures == 1)
        var later = g.state
        later.seq += 5
        g.rig.server.unanswered = []
        g.answers["game:join"] = ["ok": true, "state": try JSONValue(encoding: later)]
        await g.rig.time.advance(2_000)
        #expect(g.rig.sent("game:join").count == 3)
        #expect(g.live.game.state.seq == later.seq)
        #expect(g.live.game.syncFailures == 0)
        await g.rig.time.advance(20_000)
        #expect(g.rig.sent("game:join").count == 3)
        g.live.detach()
    }

    @Test("a server that restarts says so") func draining() async throws {
        let g = try game()
        g.answers["game:join"] = ["ok": false, "code": "draining"]
        await g.join()
        #expect(g.live.game.toast?.code == .draining)
        g.answers["game:join"] = nil
        await g.rig.time.advance(2_000)
        #expect(g.live.game.joined)
        g.live.detach()
    }

    // MARK: What happens once

    @Test("new ratings are told once, for this game only") func ratings() async throws {
        let g = try game()
        await g.join()
        func change(_ before: Int, _ delta: Int) -> JSONValue {
            ["pool": "blitz", "before": .int(Int64(before)), "after": .int(Int64(before + delta)), "delta": .int(Int64(delta)), "provisional": true]
        }
        await g.emit("game:result", seq: g.state.seq + 1, ["ratings": ["w": change(2600, 10), "b": change(2700, -10)]], ref: "other")
        await g.emit("game:result", seq: g.state.seq + 1, ["ratings": .null])
        #expect(g.outcomes.isEmpty)
        #expect(g.live.report != nil)
        for _ in 0..<2 {
            await g.emit("game:result", seq: g.state.seq + 1, ["ratings": ["w": change(2845, -121), "b": change(2555, 121)]])
        }
        #expect(g.outcomes == [.ratingsChanged])
        #expect(g.live.report?.ratings?[.white].after == 2724)
        g.live.detach()
    }

    @Test("the rematch opens; who accepted it is not told that somebody did") func rematch() async throws {
        let g = try game()
        await g.join()
        await g.emit("rematch:started", seq: g.state.seq + 1, ["newRef": "cnewgame1", "colors": ["w": "a", "b": "b"]])
        #expect(g.outcomes == [.open(ref: "cnewgame1")])
        func acceptedRematch(_ ref: String) -> Bool {
            var next = g.state
            next.ref = ref
            return LiveGameController(next, realtime: g.rig.connection) { next }.game.acceptedRematch
        }
        #expect(!acceptedRematch("cnewgame1"))

        let over = try game { state in
            state.phase = .ended
            state.result = GameResult(winner: state.mySide, method: .resignation, ply: state.absolutePly, endedAt: SocketScript.plannedStart - 1_000)
            state.rematch = .init(by: state.mySide!.opposite, expiresAt: SocketScript.plannedStart + 20_000, offersUsed: 1)
        }
        await over.join()
        #expect(over.live.view.primary == .overRematchReceived)
        over.answers["rematch:accept"] = ["ok": true, "newRef": "cnewgame2"]
        over.live.answerRematch(accept: true)
        await settle()
        #expect(over.outcomes == [.open(ref: "cnewgame2")])
        #expect(acceptedRematch("cnewgame2"))
        g.live.detach()
        over.live.detach()
    }

    @Test("a pairing the daily limit made casual is said once, after the join") func pairCap() async throws {
        let g = try Game(try Self.state("live-middlegame"), pairCapped: true)
        #expect(g.live.game.toast == nil)
        await g.join()
        #expect(g.live.game.toast?.code == .pairCap)
        g.live.act(.clearToast)
        g.rig.server.drop()
        await g.rig.time.advance(1_000)
        #expect(g.live.game.toast?.code != .pairCap)
        g.live.detach()
    }

    // MARK: The clock

    @Test("it asks for the time with the join and every ten seconds, not in the background and not after the end")
    func pings() async throws {
        let g = try game()
        let server = g.rig.server
        g.rig.server.answer = { [answer = g.rig.server.answer] c in
            c.name == "clock:ping" ? ["ok": true, "c": c.payload["c"] ?? 0, "s": .int(Int64(server.now + 7_000))] : answer?(c)
        }
        await g.join()
        #expect(g.rig.sent("clock:ping").count == 1)
        #expect(g.live.serverNow == g.rig.time.nowMs + 7_000)
        await g.rig.time.advance(10_000)
        #expect(g.rig.sent("clock:ping").count == 2)
        g.rig.connection.enterBackground()
        await g.rig.time.advance(10_000)
        #expect(g.rig.sent("clock:ping").count == 2)
        g.rig.connection.enterForeground()
        await g.rig.time.advance(10_000)
        #expect(g.rig.sent("clock:ping").count == 3)
        await g.emit("game:ended", seq: g.state.seq + 1, [
            "winner": .string(g.state.mySide!.rawValue), "method": "resignation", "ply": .int(Int64(g.state.absolutePly)), "endedAt": .int(Int64(g.rig.time.nowMs)),
            "clocks": ["w": 1_000, "b": 1_000, "run": .null, "at": .int(Int64(g.rig.time.nowMs))], "abortedBy": .null,
        ])
        #expect(g.outcomes == [.ended])
        #expect(g.live.view.primary == .overResignWin)
        await g.rig.time.advance(30_000)
        #expect(g.rig.sent("clock:ping").count == 3)
        g.live.detach()
    }

    @Test("signing out leaves the game first") func signOut() async throws {
        let g = try game()
        await g.join()
        g.rig.connection.setSignedIn(false)
        await settle()
        #expect(g.rig.sent("game:leave").count == 1)
        #expect(g.rig.connection.status == .idle)
    }
}
