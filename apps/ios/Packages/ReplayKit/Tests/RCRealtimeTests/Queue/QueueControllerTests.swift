import RCChess
import RCData
import Testing

@testable import RCRealtime

@MainActor
@Suite("Searching for an opponent")
struct QueueControllerTests {
    @MainActor
    final class Search {
        let rig: Rig
        let queue: QueueController
        var outcomes: [QueueController.Outcome] = []
        var liveGame: String?
        var answers: [String: JSONValue] = [:]

        init(_ request: QueueRequest = QueueRequest(tc: .m5i3), scripts: [SocketScript] = []) {
            rig = Rig(scripts: scripts)
            var live: () -> String? = { nil }
            queue = QueueController(request, realtime: rig.connection) { live() }
            live = { [unowned self] in liveGame }
            queue.onOutcome = { [unowned self] in outcomes.append($0) }
            if scripts.isEmpty {
                rig.server.answer = { [unowned self] c in answers[c.name] ?? (c.name == "queue:join" ? ticket(c.payload) : ["ok": true]) }
            }
        }

        /// The answer of the real server: a search that says when it began goes on.
        func ticket(_ payload: JSONValue) -> JSONValue {
            let now = rig.time.nowMs
            var t = QueueModelTests.ticket
            t.joinedAt = payload["since"]?.intValue ?? now
            t.serverNow = now
            t.widenAt = t.joinedAt + 20_000
            t.mergeAt = t.joinedAt + 40_000
            t.timeoutAt = t.joinedAt + 60_000
            guard case .object(var fields)? = try? JSONValue(encoding: t) else { return .null }
            fields["ok"] = true
            return .object(fields)
        }

        func match() {
            var m = QueueModelTests.match
            m.serverNow = rig.time.nowMs
            m.startsAt = m.serverNow + 3_000
            rig.server.emit("queue:matched", (try? JSONValue(encoding: m)) ?? .null, forUser: true)
        }

        func start() async {
            queue.start()
            await settle()
        }
    }

    @Test("joins with the choices, and leaves with the screen") func joins() async {
        let s = Search(QueueRequest(tc: .m3i2, position: .start, color: .white))
        await s.start()
        #expect(s.rig.sent("queue:join") == [["tc": "3+2", "position": "start", "color": "w"]])
        #expect(s.queue.model.state == .searching)
        #expect(s.rig.connection.screens.isSearching)
        await s.rig.time.advance(7_000)
        #expect(s.queue.elapsed == 7_000)
        s.queue.stop()
        await settle()
        #expect(s.rig.sent("queue:leave").count == 1)
        #expect(s.rig.connection.status == .idle)
        #expect(!s.rig.connection.screens.isSearching)
    }

    @Test("the match opens a second after the countdown, once; the connection waits for the game") func opens() async {
        let s = Search()
        await s.start()
        s.match()
        await settle()
        #expect(s.queue.model.state == .matched)
        #expect(s.queue.remaining == 3_000)
        await s.rig.time.advance(3_999)
        #expect(s.outcomes.isEmpty)
        await s.rig.time.advance(1)
        #expect(s.outcomes == [.open(gameRef: QueueModelTests.match.gameRef)])
        s.queue.openGame()
        #expect(s.outcomes.count == 1)
        s.queue.stop()
        await s.rig.time.advance(4_999)
        #expect(s.rig.connection.status == .live)
        #expect(s.rig.sent("queue:leave").isEmpty)
        await s.rig.time.advance(1)
        #expect(s.rig.connection.status == .idle)
    }

    @Test("“Go to the Board” does not wait") func goNow() async {
        let s = Search()
        await s.start()
        s.match()
        await settle()
        s.queue.openGame()
        #expect(s.outcomes.count == 1)
        await s.rig.time.advance(10_000)
        #expect(s.outcomes.count == 1)
        s.queue.stop()
    }

    @Test("a reconnect joins again with the time of the first search, not faster than the server allows") func reconnect() async {
        let s = Search()
        await s.start()
        let since = s.rig.time.nowMs
        await s.rig.time.advance(1_000)
        s.rig.server.drop()
        await s.rig.time.advance(500)
        #expect(s.rig.connection.status == .live)
        #expect(s.rig.sent("queue:join").count == 1)
        #expect(s.queue.model.state == .searching)
        await s.rig.time.advance(500)
        #expect(s.rig.sent("queue:join").last?["since"]?.intValue == since)
        #expect(s.queue.elapsed == 2_000)
        s.queue.stop()
    }

    @Test("a short limit is waited out without a word; a long one is told") func limits() async {
        let s = Search()
        s.answers["queue:join"] = ["ok": false, "code": "rate_limited", "retryAfterMs": 1_500]
        await s.start()
        #expect(s.queue.model.state == .initializing)
        s.answers["queue:join"] = ["ok": false, "code": "rate_limited", "retryAfterMs": 272_000]
        await s.rig.time.advance(2_000)
        #expect(s.rig.sent("queue:join").count == 2)
        let now = s.rig.time.nowMs
        #expect(s.queue.model.failure?.kind == .rateLimited(retryAt: now + 272_000))
        #expect(s.queue.left(until: now + 272_000) == 272_000)
        s.queue.stop()
    }

    @Test("a token without the right to play online is renewed once") func newToken() async {
        let s = Search()
        s.answers["queue:join"] = ["ok": false, "code": "not_allowed"]
        await s.start()
        #expect(s.rig.tokens.fetched == 2)
        #expect(s.queue.model.state == .initializing)
        await s.rig.time.advance(2_000)
        #expect(s.queue.model.failure?.kind == .general)
        #expect(s.rig.tokens.fetched == 2)
        s.queue.stop()
    }

    @Test("a server that restarts, a game that could not be created, a membership that ended") func serverTrouble() async {
        let s = Search()
        s.answers["queue:join"] = ["ok": false, "code": "draining"]
        await s.start()
        #expect(s.queue.model.isRestarting)
        s.answers["queue:join"] = nil
        await s.rig.time.advance(3_000)
        #expect(s.queue.model.state == .searching)
        s.rig.server.emit("game:error", ["ref": "x", "code": "internal"])
        await settle()
        #expect(s.queue.model.failure?.code == .internal)
        s.answers["queue:join"] = ["ok": false, "code": "not_member"]
        s.queue.retry()
        await s.rig.time.advance(2_000)
        #expect(s.outcomes == [.paywall])
        s.queue.stop()
    }

    @Test("no connection for ten seconds is an error") func noConnection() async {
        let s = Search()
        s.rig.server.door = .broken
        await s.start()
        await s.rig.time.advance(9_999)
        #expect(s.queue.model.state == .initializing)
        await s.rig.time.advance(1)
        #expect(s.queue.model.failure == .init(kind: .general, code: .connect))
        s.queue.stop()
    }

    @Test("offline waits and goes on") func offline() async {
        let s = Search()
        await s.start()
        s.rig.server.door = .broken
        s.rig.server.drop()
        s.rig.network.change(false)
        await settle()
        #expect(s.queue.model.state == .offline)
        s.rig.server.door = .open
        await s.rig.time.advance(3_000)
        s.rig.network.change(true, ["en0"])
        await settle()
        #expect(s.queue.model.state == .searching)
        #expect(s.rig.sent("queue:join").last?["since"] != nil)
        s.queue.stop()
    }

    @Test("cancel tells the server first, but does not wait long") func cancel() async {
        let s = Search()
        await s.start()
        s.queue.cancel()
        await settle()
        #expect(s.outcomes == [.cancelled])

        let slow = Search()
        slow.rig.server.unanswered = ["queue:leave"]
        await slow.start()
        slow.queue.cancel()
        await slow.rig.time.advance(1_999)
        #expect(slow.outcomes.isEmpty)
        await slow.rig.time.advance(1)
        #expect(slow.outcomes == [.cancelled])

        let lucky = Search()
        lucky.rig.server.unanswered = ["queue:leave"]
        await lucky.start()
        lucky.queue.cancel()
        lucky.match()
        await lucky.rig.time.advance(5_000)
        #expect(lucky.outcomes == [.open(gameRef: QueueModelTests.match.gameRef)])
        for x in [s, slow, lucky] { x.queue.stop() }
    }

    // MARK: Background

    @Test("in the background the search stops at once; back within 70 seconds it goes on") func shortBackground() async {
        let s = Search()
        await s.start()
        let since = s.rig.time.nowMs
        await s.rig.time.advance(5_000)
        s.rig.connection.enterBackground()
        await settle()
        #expect(s.rig.sent("queue:leave").count == 1)
        s.rig.connection.suspend()
        s.rig.time.jump(20_000)
        s.rig.connection.enterForeground()
        await settle()
        #expect(s.rig.sent("queue:join").count == 2)
        #expect(s.rig.sent("queue:join").last?["since"]?.intValue == since)
        #expect(s.queue.model.state == .widened)
        #expect(s.queue.elapsed == 25_000)
        s.queue.stop()
    }

    @Test("longer away: the search is over, and a game that was made meanwhile opens") func longBackground() async {
        for game in [nil, "cgame9"] {
            let s = Search()
            s.liveGame = game
            await s.start()
            s.rig.connection.enterBackground()
            await settle()
            s.rig.connection.suspend()
            s.rig.time.jump(300_000)
            s.rig.connection.enterForeground()
            await settle()
            #expect(s.queue.model.failure?.kind == .stopped)
            #expect(s.rig.sent("queue:join").count == 1)
            #expect(s.outcomes == (game.map { [.open(gameRef: $0)] } ?? []))
            s.queue.stop()
        }
    }

    @Test("a match made while the app was away opens at once") func matchedAway() async {
        let s = Search()
        await s.start()
        s.rig.connection.enterBackground()
        s.answers["queue:join"] = ["ok": false, "code": "already_in_game", "gameRef": "cgame9"]
        s.rig.time.jump(10_000)
        s.rig.connection.enterForeground()
        await settle()
        #expect(s.outcomes == [.open(gameRef: "cgame9")])
        s.queue.stop()
    }

    // MARK: The stories of the fixtures

    @Test("a match after six seconds") func matchScript() async throws {
        let s = Search(QueueRequest(tc: .m5i3, position: .legend), scripts: try Scripts.all())
        await s.start()
        #expect(s.queue.model.state == .initializing)
        await s.rig.time.advance(100)
        #expect(s.queue.model.state == .searching)
        #expect(s.queue.model.joined?.ticket.preview?.name == "Kasparov’s Immortal")
        await s.rig.time.advance(6_100)
        #expect(s.queue.model.state == .matched)
        await s.rig.time.advance(4_000)
        #expect(s.outcomes.count == 1)
        s.queue.stop()
    }

    @Test("nobody after a minute") func nobodyScript() async throws {
        let s = Search(QueueRequest(tc: .m1i0), scripts: try Scripts.all())
        await s.start()
        await s.rig.time.advance(21_000)
        #expect(s.queue.model.state == .widened)
        await s.rig.time.advance(41_000)
        #expect(s.queue.model.state == .timeout)
        s.queue.stop()
    }
}
