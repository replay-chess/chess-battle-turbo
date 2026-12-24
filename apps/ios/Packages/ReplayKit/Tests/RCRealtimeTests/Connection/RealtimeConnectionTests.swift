import RCChess
import RCData
import Testing

@testable import RCRealtime

@MainActor
@Suite("The realtime connection")
struct RealtimeConnectionTests {
    // MARK: Opening

    @Test("nobody holds it, nothing opens; a hold opens one socket with the token, the number 2 and the build")
    func opens() async {
        let rig = Rig()
        await rig.time.advance(60_000)
        #expect(rig.connection.status == .idle)
        #expect(rig.tokens.fetched == 0)

        let hold = rig.connection.hold(.user)
        #expect(rig.connection.status == .connecting)
        await settle()
        #expect(rig.connection.status == .live)
        #expect(rig.server.opened.map(\.absoluteString) == ["wss://ws.example.test/socket.io/?EIO=4&transport=websocket"])
        #expect(rig.server.credentials == [["token": "token-1", "proto": 2, "build": "ios-1.0(1)"]])

        let second = rig.connection.hold(.game)
        await settle()
        #expect(rig.server.opened.count == 1)
        hold.release()
        hold.release()  // twice is harmless
        await settle()
        #expect(rig.connection.status == .live)
        second.release()
        await settle()
        #expect(rig.connection.status == .idle)
        #expect(rig.server.goodbyes == 1)
        await rig.time.advance(60_000)
        #expect(rig.server.opened.count == 1)
    }

    @Test("a hold that is forgotten lets go") func deinitReleases() async {
        let rig = Rig()
        var hold: RealtimeHold? = await rig.live()
        #expect(rig.connection.status == .live)
        _ = hold
        hold = nil
        await settle()
        #expect(rig.connection.status == .idle)
    }

    @Test("let go before the token arrives: no socket") func releasedEarly() async {
        let rig = Rig()
        rig.tokens.delay = 1_000
        rig.connection.hold(.user).release()
        await rig.time.advance(2_000)
        #expect(rig.tokens.fetched == 1)
        #expect(rig.server.opened.isEmpty)
        #expect(rig.connection.status == .idle)
    }

    @Test("handlers added early see the first message; an unknown event disturbs nobody") func earlyHandlers() async {
        let rig = Rig()
        var names: [String] = []
        let s = rig.connection.on(["session:hello", "a:b"]) { names.append($0.name) }
        let all = rig.connection.on([]) { names.append("*" + $0.name) }
        let hold = await rig.live()
        rig.server.emit("future:event", ["x": 1])
        rig.server.emit("a:b", [:])
        await settle()
        #expect(names == ["session:hello", "*session:hello", "*future:event", "a:b", "*a:b"])
        s.cancel()
        all.cancel()
        rig.server.emit("a:b", [:])
        await settle()
        #expect(names.count == 5)
        hold.release()
    }

    @Test("events(_:) gives them in order") func stream() async {
        let rig = Rig()
        let hold = await rig.live()
        let events = rig.connection.events("n")
        for i in 1...3 { rig.server.emit("n", ["i": .int(Int64(i))]) }
        var got: [Int] = []
        for await e in events {
            got.append(e.payload["i"]?.intValue ?? 0)
            if got.count == 3 { break }
        }
        #expect(got == [1, 2, 3])
        hold.release()
    }

    // MARK: Commands

    @Test("answers find their commands; refusals carry the server's code") func answers() async throws {
        let rig = Rig()
        let hold = await rig.live()
        rig.server.answer = { command in
            command.name == "good" ? ["ok": true, "n": command.payload["n"] ?? 0] : ["ok": false, "code": "rate_limited", "retryAfterMs": 300]
        }
        async let a = rig.connection.request("good", ["n": 1])
        async let b = rig.connection.request("good", ["n": 2])
        #expect(try await (a["n"], b["n"]) == (1, 2))
        await #expect(throws: RealtimeError(code: "rate_limited", details: ["ok": false, "code": "rate_limited", "retryAfterMs": 300])) {
            try await rig.connection.request("bad", [:])
        }
        #expect(try await rig.connection.command("bad", [:]) == Ack(["ok": false, "code": "rate_limited", "retryAfterMs": 300]))
        hold.release()
    }

    @Test("no answer in time, and no connection") func unanswered() async {
        let rig = Rig()
        await #expect(throws: RealtimeError.notConnected) { try await rig.connection.request("x", [:]) }
        let hold = await rig.live()
        rig.server.unanswered = ["x"]
        let connection = rig.connection
        let slow = Task { () -> RealtimeError? in
            do throws(RealtimeError) { _ = try await connection.command("x", [:], timeout: .seconds(5)) } catch { return error }
            return nil
        }
        await rig.time.advance(4_999)
        #expect(!slow.isCancelled)
        await rig.time.advance(1)
        #expect(await slow.value == .timedOut)

        // The link breaks: the command may have run, so it counts as unanswered, and the status is already the new one.
        let status = Task { () -> (RealtimeError?, RealtimeStatus) in
            do throws(RealtimeError) { _ = try await connection.command("x", [:], timeout: .seconds(5)) } catch { return (error, connection.status) }
            return (nil, connection.status)
        }
        await settle()
        rig.server.drop()
        let (error, after) = await status.value
        #expect(error == .timedOut)
        #expect(after == .reconnecting)
        hold.release()
    }

    @Test("a command that is too big is not sent: the server would close the socket") func tooBig() async {
        let rig = Rig()
        let hold = await rig.live()
        await #expect(throws: RealtimeError(code: "payload_too_large")) {
            try await rig.connection.request("x", ["text": .string(String(repeating: "a", count: 17_000))])
        }
        #expect(rig.connection.status == .live)
        #expect(rig.server.commands.isEmpty)
        hold.release()
    }

    // MARK: Losing the connection

    @Test("a lost connection comes back after a short wait and joins its rooms again") func reconnects() async {
        let rig = Rig()
        let hold = await rig.live()
        var log: [String] = []
        let room = rig.connection.room(join: { log.append("join") }, leave: { log.append("leave") })
        let s = rig.connection.onStatus { log.append($0.rawValue) }
        #expect(log == ["join"])
        rig.server.drop()
        await settle()
        #expect(rig.connection.status == .reconnecting)
        await rig.time.advance(499)
        #expect(rig.connection.status == .reconnecting)
        await rig.time.advance(1)
        #expect(rig.connection.status == .live)
        #expect(log == ["join", "reconnecting", "live", "join"])
        room.cancel()
        #expect(log.last == "leave")
        s.cancel()
        hold.release()
    }

    @Test("the wait doubles up to five seconds; the first connection stays “connecting”") func backOff() async {
        let rig = Rig()
        rig.server.door = .broken
        let hold = rig.connection.hold(.user)
        await settle()
        var tries = [rig.server.opened.count]
        for wait in [500, 1_000, 2_000, 4_000, 5_000, 5_000] {
            #expect(rig.connection.status == .connecting)
            await rig.time.advance(wait - 1)
            #expect(rig.server.opened.count == tries.last)
            await rig.time.advance(1)
            tries.append(rig.server.opened.count)
        }
        #expect(tries == [1, 2, 3, 4, 5, 6, 7])
        #expect(rig.tokens.fetched == 1)  // the token is still good

        rig.server.door = .open
        rig.connection.reconnect()  // the person taps Try Again
        await settle()
        #expect(rig.connection.status == .live)
        hold.release()
    }

    @Test("no ping for longer than the server promised: the connection is dead") func silence() async {
        let rig = Rig()
        let hold = await rig.live()
        await rig.time.advance(120_000)
        #expect(rig.server.opened.count == 1)  // pings keep it
        rig.server.door = .mute
        rig.server.drop()
        await rig.time.advance(500)
        #expect(rig.connection.status == .live)
        await rig.time.advance(17_999)
        #expect(rig.connection.status == .live)
        await rig.time.advance(1)
        #expect(rig.connection.status == .reconnecting)
        hold.release()
    }

    @Test("a server that never opens the connection is given up after ten seconds") func openTimeout() async {
        let rig = Rig()
        rig.server.door = .refuses("later")
        let hold = await rig.live()
        #expect(rig.connection.status == .reconnecting)
        hold.release()
    }

    @Test("the network goes and comes back") func network() async {
        let rig = Rig()
        let hold = await rig.live()
        rig.network.change(false)
        #expect(rig.connection.status == .offline)
        // Back within the time of the pings, on the same interface: the connection never broke.
        rig.network.change(true, ["en0"])
        #expect(rig.connection.status == .live)
        #expect(rig.server.opened.count == 1)
        // Wi-Fi to mobile: the old socket is dead, no point in waiting for the pings to say so.
        rig.network.change(true, ["pdp_ip0"])
        await settle()
        #expect(rig.connection.status == .live)
        #expect(rig.server.opened.count == 2)
        // Another interface appears beside it: nothing happens.
        rig.network.change(true, ["en0", "pdp_ip0"])
        await settle()
        #expect(rig.server.opened.count == 2)
        // Offline for a long time.
        rig.network.change(false)
        rig.server.door = .broken
        rig.server.drop()
        await rig.time.advance(30_000)
        #expect(rig.connection.status == .offline)
        rig.server.door = .open
        rig.network.change(true, ["en0"])
        await settle()
        #expect(rig.connection.status == .live)
        hold.release()
    }

    // MARK: The token

    @Test("a refused token is replaced every three seconds; the status tells when") func unauthorized() async {
        let rig = Rig()
        rig.server.door = .refuses("unauthorized")
        let hold = await rig.live(.game)
        let start = rig.time.nowMs
        #expect(rig.connection.status == .unauthorized)
        #expect(rig.connection.auth == .refreshing(retryAt: start + 3_000, since: start))
        #expect(rig.tokens.fetched == 1)
        await rig.time.advance(3_000)
        #expect(rig.tokens.fetched == 2)
        #expect(rig.connection.auth == .refreshing(retryAt: start + 6_000, since: start))
        rig.server.door = .open
        await rig.time.advance(3_000)
        #expect(rig.connection.status == .live)
        #expect(rig.connection.auth == .recovered)
        await rig.time.advance(3_000)
        #expect(rig.connection.auth == .ok)
        hold.release()
    }

    @Test("after two minutes it gives up, until somebody asks again") func unauthorizedForGood() async {
        let rig = Rig()
        rig.tokens.answer = .refused
        let hold = await rig.live(.game)
        await rig.time.advance(130_000)
        #expect(rig.connection.status == .unauthorized)
        #expect(rig.connection.auth == .failed)
        let fetched = rig.tokens.fetched
        #expect(fetched == 42)
        await rig.time.advance(60_000)
        #expect(rig.tokens.fetched == fetched)
        rig.tokens.answer = nil
        rig.connection.reconnect()
        await settle()
        #expect(rig.connection.status == .live)
        #expect(rig.connection.auth == .ok)
        hold.release()
    }

    @Test("no token because the web server does not answer: wait like for a lost connection") func tokenUnavailable() async {
        let rig = Rig()
        rig.tokens.answer = .unavailable
        let hold = await rig.live()
        #expect(rig.connection.status == .connecting)
        rig.tokens.answer = nil
        await rig.time.advance(500)
        #expect(rig.connection.status == .live)
        hold.release()
    }

    @Test("a running connection gets a new token two minutes before the old one ends") func refresh() async {
        let rig = Rig()
        rig.server.answer = { $0.name == "session:refresh_token" ? ["ok": true, "ent": 0] : nil }
        let hold = await rig.live()
        await rig.time.advance(3_600_000 - 120_000 - 1)
        #expect(rig.tokens.fetched == 1)
        await rig.time.advance(1)
        #expect(rig.tokens.fetched == 2)
        #expect(rig.sent("session:refresh_token") == [["token": "token-2"]])
        await rig.time.advance(3_480_000)
        #expect(rig.sent("session:refresh_token").count == 2)
        #expect(rig.server.opened.count == 1)
        hold.release()
    }

    @Test("this build is too old: stop") func upgrade() async {
        let rig = Rig()
        rig.server.door = .refuses("upgrade_required")
        let hold = await rig.live()
        #expect(rig.connection.status == .upgradeRequired)
        await rig.time.advance(600_000)
        rig.connection.reconnect()
        await settle()
        #expect(rig.server.opened.count == 1)
        hold.release()
        await settle()
        #expect(rig.connection.status == .upgradeRequired)
    }

    @Test("thrown out by the server: back at once with a new token, but not in a circle") func kicked() async {
        let rig = Rig()
        let hold = await rig.live()
        await rig.time.advance(6_000)
        rig.server.kick()
        await settle()
        #expect(rig.connection.status == .live)
        #expect(rig.server.credentials.last?["token"] == "token-2")
        rig.server.kick()  // right after it opened
        await settle()
        #expect(rig.connection.status == .reconnecting)
        await rig.time.advance(500)
        #expect(rig.connection.status == .live)
        hold.release()
    }

    // MARK: Missed events (port of apps/web/lib/realtime/resync.test.ts)

    @Test("which connections missed something") func missed() {
        func missed(_ before: (String, Int)?, _ boot: String, _ useq: Int, _ last: Int) -> Bool {
            RealtimeConnection.missedEvents(before: before.map { (bootId: $0.0, useq: $0.1) }, bootId: boot, useq: useq, lastUseq: last)
        }
        #expect(!missed(nil, "a", 7, 0))
        #expect(missed(("a", 7), "b", 0, 9))
        #expect(missed(("a", 7), "a", 10, 9))
        #expect(!missed(("a", 7), "a", 9, 9))
        #expect(!missed(("a", 7), "a", 7, 0))
    }

    @Test("a gap in the numbers after a reconnect asks for fresh data once") func resync() async {
        let rig = Rig()
        var resyncs = 0
        let s = rig.connection.on([RealtimeEvent.resync]) { _ in resyncs += 1 }
        let hold = await rig.live()
        rig.server.emit("analysis:progress", [:], forUser: true)
        await settle()
        rig.server.drop()
        await rig.time.advance(1_000)
        #expect(resyncs == 0)  // nothing happened in between
        rig.server.drop()
        rig.server.emit("analysis:done", [:], forUser: true)  // nobody hears it
        await rig.time.advance(1_000)
        #expect(resyncs == 1)
        rig.server.bootId = "after-a-deploy"
        rig.server.drop()
        await rig.time.advance(5_000)
        #expect(resyncs == 2)
        s.cancel()
        hold.release()
    }

    // MARK: The app comes and goes

    @Test("suspended without a game: closed, and open again in the foreground") func background() async {
        let rig = Rig()
        let hold = await rig.live()
        #expect(!rig.connection.hasCriticalHold)
        var events: [RealtimeLifecycleEvent] = []
        let s = rig.connection.onLifecycle { events.append($0) }
        rig.connection.enterBackground()
        #expect(rig.connection.status == .live)
        rig.connection.suspend()
        #expect(rig.connection.status == .idle)
        #expect(rig.server.goodbyes == 1)
        await rig.time.advance(60_000)
        #expect(rig.server.opened.count == 1)
        rig.connection.enterForeground()
        await settle()
        #expect(rig.connection.status == .live)
        #expect(events == [.background, .suspending, .foreground])
        s.cancel()
        hold.release()
    }

    @Test("suspended during a game: the socket stays, and is replaced when it went silent meanwhile") func backgroundGame() async {
        let rig = Rig()
        let hold = await rig.live(.game)
        #expect(rig.connection.hasCriticalHold)
        rig.connection.enterBackground()
        rig.connection.suspend()
        #expect(rig.connection.status == .live)
        rig.time.jump(5_000)
        rig.connection.enterForeground()
        await settle()
        #expect(rig.server.opened.count == 1)  // back quickly
        rig.connection.suspend()
        rig.time.jump(25_000)
        rig.connection.enterForeground()
        await settle()
        #expect(rig.server.opened.count == 2)
        #expect(rig.connection.status == .live)
        hold.release()
    }

    @Test("signing out leaves the rooms, closes the socket and forgets the token") func signOut() async {
        let rig = Rig()
        let hold = await rig.live()
        var events: [RealtimeLifecycleEvent] = []
        let s = rig.connection.onLifecycle { events.append($0) }
        rig.connection.setSignedIn(false)
        #expect(events == [.signOut])
        #expect(rig.connection.status == .idle)
        await rig.time.advance(60_000)
        #expect(rig.server.opened.count == 1)
        rig.server.bootId = "another"
        var resyncs = 0
        let r = rig.connection.on([RealtimeEvent.resync]) { _ in resyncs += 1 }
        rig.connection.setSignedIn(true)
        await settle()
        #expect(rig.connection.status == .live)
        #expect(rig.server.credentials.last?["token"] == "token-2")
        #expect(resyncs == 0)  // another person has missed nothing
        s.cancel()
        r.cancel()
        hold.release()
    }

    @Test("a token that was on its way at sign-out is not used for the next person") func lateToken() async {
        let rig = Rig()
        rig.tokens.delay = 1_000
        let hold = rig.connection.hold(.user)
        await settle()
        rig.connection.setSignedIn(false)
        rig.tokens.delay = 3_000
        rig.connection.setSignedIn(true)
        await rig.time.advance(1_000)  // token-1, of the first person, arrives
        rig.connection.reconnect()
        await rig.time.advance(10_000)
        #expect(rig.connection.status == .live)
        #expect(!rig.server.credentials.isEmpty)
        #expect(!rig.server.credentials.contains { $0["token"] == "token-1" })
        hold.release()
    }

    @Test("a token is never part of a text") func redacted() {
        let token = SocketToken(token: "secret-value", expiresAt: 1)
        #expect(!"\(token)".contains("secret"))
        #expect(!String(reflecting: token).contains("secret"))
    }
}
