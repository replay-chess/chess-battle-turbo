import RCChess
import RCData
import Testing

@testable import RCRealtime

/// The stories of packages/native-fixtures, made with the server's own game machine, played by the real connection and the
/// real controllers.
@MainActor
@Suite("Socket scripts")
struct SocketScriptTests {
    @Test("every script can be read; the first scenario with a name wins") func read() throws {
        let scripts = try Scripts.all()
        #expect(scripts.count >= 10)
        #expect(Set(scripts.map(\.name)).count == scripts.count)
        #expect(scripts.allSatisfy { !$0.steps.isEmpty && $0.open.hasPrefix("/") })
    }

    @Test("moments move with the clock, small numbers stay") func filled() {
        let body: JSONValue = ["c": "$c", "s": "$now", "at": 1_798_137_006_000, "left": 300_000, "list": ["$x", 1_798_137_000_000]]
        #expect(SocketScript.filled(body, from: ["c": 5], now: 99, shift: 250)
            == ["c": 5, "s": 99, "at": 1_798_137_006_250, "left": 300_000, "list": [.null, 1_798_137_000_250]])
    }

    /// Does what the person does: whenever the script waits for a command, press the button that sends it.
    @discardableResult
    private func play(_ name: String, _ look: (LiveGameController, String) -> Void = { _, _ in }) async throws -> (LiveGameController, Rig, [LiveGameController.Outcome]) {
        let script = try #require(try Scripts.all().first { $0.name == name })
        let rig = Rig(scripts: try Scripts.all())
        var outcomes: [LiveGameController.Outcome] = []
        var live: LiveGameController?
        for (i, step) in script.steps.enumerated() {
            guard case .wait(let command, let payload) = step.step else {
                await rig.time.advance(step.afterMs)
                if case .emit(let event, _) = step.step, let live { look(live, event) }
                continue
            }
            await rig.time.advance(300)
            switch command {
            case "game:join":
                live?.detach()
                guard case .ack(let answer) = script.steps[i + 1].step else { throw RealtimeError.timedOut }
                let state = try answer["state"]!.decode(GameState.self)
                #expect(payload["ref"]?.stringValue == state.ref)
                live = LiveGameController(state, realtime: rig.connection) { state }
                live?.onOutcome = { outcomes.append($0) }
                live?.attach()
            case "study:ready": live?.ready()
            case "game:move": live?.move(payload["uci"]!.stringValue!)
            case "draw:offer": live?.offerDraw()
            case "draw:accept": live?.answerDraw(accept: true)
            case "draw:decline": live?.answerDraw(accept: false)
            case "rematch:accept": live?.answerRematch(accept: true)
            case "rematch:offer": live?.offerRematch()
            default: Issue.record("\(name) waits for \(command)")
            }
            await settle()
        }
        await rig.time.advance(1_000)
        let game = try #require(live)
        #expect(rig.sent("game:sync").isEmpty, "a gap in the script, or an event this client does not read")
        #expect(!game.game.needsSync)
        return (game, rig, outcomes)
    }

    @Test("a friend game to the mate") func checkmate() async throws {
        let (live, rig, outcomes) = try await play("friend-game-checkmate")
        #expect(live.view.primary == .overCheckmateWin)
        #expect(live.view.result?.moveNumber == 17)
        #expect(outcomes.first == .ended)
        #expect(rig.connection.status == .live)
        live.detach()
    }

    @Test("a draw is offered, declined, offered back and accepted") func draw() async throws {
        var seen: [GameScreenState] = []
        let (live, _, _) = try await play("draw-offer") { live, _ in seen.append(live.view.primary) }
        #expect(live.view.primary == .overAgreement)
        #expect(seen.contains(.drawReceived))
        #expect(seen.contains(.drawDeclined))
        live.detach()
    }

    @Test("the opponent goes and comes back; the countdown is the server's") func returns() async throws {
        var away: GameViewState?
        let (live, _, _) = try await play("opponent-disconnects-returns") { live, event in
            if event == "presence:update", live.view.zone == .opponentAway { away = live.view }
        }
        #expect(away?.primary == .opponentDisconnected)
        #expect(away?.countdown?.kind == .grace)
        #expect(live.view.primary == .overCheckmateWin)
        live.detach()
    }

    @Test("the opponent does not come back") func abandoned() async throws {
        let (live, _, _) = try await play("opponent-abandons")
        #expect(live.view.primary == .overAbandoned)
        #expect(live.view.result?.kind == .win)
        live.detach()
    }

    @Test("a rematch with the other colour") func rematch() async throws {
        var sides: Set<Side> = []
        let (live, _, outcomes) = try await play("rematch") { live, _ in if let side = live.game.state.mySide { sides.insert(side) } }
        #expect(sides == [.white, .black])
        #expect(outcomes.contains(.open(ref: live.ref)))
        #expect(live.game.state.rematchOf != nil)
        live.detach()
    }

    @Test("an unknown command is refused and the story goes on") func unknown() async throws {
        let rig = Rig(scripts: try Scripts.all())
        let hold = await rig.live()
        #expect(try await rig.connection.command("nobody:knows", [:]) == Ack(["ok": false, "code": "internal", "message": "Not in the script"]))
        #expect(try await rig.connection.command("presence:unwatch", ["userRefs": []]).isOK)
        hold.release()
    }
}
