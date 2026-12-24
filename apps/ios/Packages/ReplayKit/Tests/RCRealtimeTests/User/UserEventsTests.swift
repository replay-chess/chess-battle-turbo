import Foundation
import Observation
import RCChess
import RCData
import Testing

@testable import RCRealtime

@MainActor @Observable
final class TestSession: SessionStoreProtocol {
    var me: Me?
    var state: SessionState = .signedOut
    var loadError: APIError? { nil }
    @ObservationIgnored var refreshed = 0

    func refresh() async throws(APIError) { refreshed += 1 }
    func update(_ change: @MainActor (inout Me) -> Void) {
        guard var next = me else { return }
        change(&next)
        me = next
    }
    func signOut() async {
        me = nil
        state = .signedOut
    }
    func signIn(_ viewer: FixtureViewer = .member, ref: String? = nil) {
        var next = viewer.me
        if let ref { next?.user.ref = ref }
        me = next
        state = .signedIn
    }
}

@MainActor
final class TestSystem: SystemStatusProtocol {
    var notice: SystemNotice? { nil }
    var updateRequired: UpdateRequirement? { nil }
    var refreshed = 0
    func refresh() async { refreshed += 1 }
}

@MainActor
@Suite("The person's room")
struct UserEventsTests {
    @MainActor
    final class Desk {
        let rig = Rig()
        let session = TestSession()
        let system = TestSystem()
        let events: UserEvents
        var notices: [UserNotice] = []

        init() {
            events = UserEvents(rig.connection, session: session, system: system, random: { 0.5 })
            events.onNotice = { [unowned self] in notices.append($0) }
            rig.server.answer = { _ in ["ok": true] }
        }

        func signedIn() async -> Desk {
            session.signIn()
            events.start()
            await settle()
            return self
        }

        func emit(_ name: String, _ payload: JSONValue) async {
            rig.server.emit(name, payload, forUser: true)
            await settle()
        }
    }

    // MARK: The session

    @Test("the socket is open while somebody is signed in") func session() async {
        let d = Desk()
        d.events.start()
        await settle()
        #expect(d.rig.connection.status == .idle)
        #expect(d.rig.server.opened.isEmpty)
        d.session.signIn()
        await settle()
        #expect(d.rig.connection.status == .live)
        d.session.signIn(ref: "somebodyelse")
        await settle()
        #expect(d.rig.connection.status == .live)
        #expect(d.rig.server.opened.count == 2)
        #expect(d.rig.server.goodbyes == 1)
        #expect(d.rig.tokens.fetched == 2)
        await d.session.signOut()
        await settle()
        #expect(d.rig.connection.status == .idle)
        #expect(d.rig.server.goodbyes == 2)
    }

    // MARK: Messages

    @Test("a friend answers a challenge") func challenge() async {
        let d = await Desk().signedIn()
        await d.emit("challenge:accepted", ["v": 1, "code": "ABCD1234", "gameRef": "cgame1", "by": ["displayName": "vera_b"]])
        await d.emit("challenge:accepted", ["v": 1, "code": "ABCD1234", "gameRef": "cgame1", "by": ["displayName": "vera_b"]])
        await d.emit("challenge:declined", ["v": 1, "code": "ABCD1234", "by": ["displayName": " "]])
        await d.emit("challenge:invited", ["v": 1, "code": "WXYZ1234", "from": ["displayName": "Martin"], "tc": "3+2"])
        #expect(d.notices == [
            UserNotice(
                id: "chl:ABCD1234", kind: .success, text: "vera_b accepted your challenge",
                action: .init(title: "Go to the Board", route: .game(ref: "cgame1"))),
            UserNotice(id: "chl:ABCD1234:declined", text: "Your friend declined. The link still works for someone else."),
            UserNotice(
                id: "chl:WXYZ1234:invited", text: "Martin challenges you to a new game (3+2)",
                action: .init(title: "Accept", route: .join(code: "WXYZ1234")), seconds: 60),
        ])
    }

    @Test("the screen of the link tells it itself") func challengeScreen() async {
        let d = await Desk().signedIn()
        var heard: [ChallengeWatch.Event] = []
        let watch = ChallengeWatch(code: "ABCD1234", realtime: d.rig.connection) { heard.append($0) }
        watch.attach()
        await d.emit("challenge:declined", ["v": 1, "code": "ABCD1234", "by": ["displayName": "vera_b"]])
        await d.emit("challenge:accepted", ["v": 1, "code": "ABCD1234", "gameRef": "cgame1", "by": ["displayName": "vera_b"]])
        await d.emit("challenge:accepted", ["v": 1, "code": "OTHER123", "gameRef": "cgame2", "by": ["displayName": "sam"]])
        #expect(heard == [.declined(by: "vera_b"), .accepted(gameRef: "cgame1", by: "vera_b")])
        #expect(d.notices.map(\.id) == ["chl:OTHER123"])

        // A short gap loses nothing.
        d.rig.server.drop()
        await d.rig.time.advance(1_000)
        #expect(heard.count == 2)
        d.rig.server.door = .broken
        d.rig.server.drop()
        await d.rig.time.advance(8_000)
        d.rig.server.door = .open
        await d.rig.time.advance(8_000)
        #expect(d.rig.connection.status == .live)
        #expect(heard.last == .reload && heard.count == 3)
        watch.detach()
        await d.emit("challenge:declined", ["v": 1, "code": "ABCD1234", "by": ["displayName": "vera_b"]])
        #expect(d.notices.count == 2)
    }

    @Test("a match: told on this device only when no search runs here") func match() async {
        let d = await Desk().signedIn()
        let match = try! JSONValue(encoding: QueueModelTests.match)
        let queue = QueueController(QueueRequest(tc: .m5i3), realtime: d.rig.connection) { nil }
        queue.start()
        await settle()
        await d.emit("queue:matched", match)
        #expect(queue.model.state == .matched)
        #expect(d.notices.isEmpty)
        queue.stop()
        await d.emit("queue:matched", match)
        await d.emit("queue:matched", match)
        #expect(d.notices.map(\.text) == ["Match found"])
        #expect(d.notices.first?.action?.route == .game(ref: QueueModelTests.match.gameRef))
    }

    @Test("a search that moved away hears of its match here") func movedMatch() async {
        let d = await Desk().signedIn()
        d.rig.server.answer = { c in c.name == "queue:join" ? QueueControllerTests.Search().ticket(c.payload) : ["ok": true] }
        let queue = QueueController(QueueRequest(tc: .m5i3), realtime: d.rig.connection) { nil }
        queue.start()
        await settle()
        await d.emit("queue:moved", [:])
        #expect(queue.model.failure?.kind == .moved)
        await d.emit("queue:matched", try! JSONValue(encoding: QueueModelTests.match))
        #expect(d.notices.count == 1)
        queue.stop()
    }

    @Test("tournaments: on the arena's screen nothing is said") func tournaments() async {
        let d = await Desk().signedIn()
        func paired(_ ref: String) -> JSONValue {
            ["slug": "cup", "gameRef": .string(ref), "color": "w", "opponent": try! JSONValue(encoding: TestArena.person("rival")), "at": 5]
        }
        let room = ArenaRoom("cup", myRef: "me", realtime: d.rig.connection)
        room.attach()
        await d.emit("tournament:paired", paired("cgame1"))
        #expect(d.notices.isEmpty)
        room.detach()
        await d.emit("tournament:paired", paired("cgame2"))
        await d.emit("tournament:starting_soon", ["slug": "cup", "name": "Sunday Fischer Cup", "startsAt": 77])
        await d.emit("tournament:cancelled", ["slug": "cup", "reason": "not_enough_players"])
        #expect(d.notices.map(\.text) == [
            "Your tournament game is ready", "Sunday Fischer Cup starts in 5 minutes", "This tournament was cancelled: not enough players joined.",
        ])
        #expect(d.notices.map(\.action?.route) == [.game(ref: "cgame2"), .tournament(slug: "cup"), nil])
    }

    @Test("an award; an export") func others() async {
        let d = await Desk().signedIn()
        await d.emit("milestone:awarded", ["v": 1, "kind": "rating", "key": "blitz:1500", "title": "New blitz high: 1520", "detail": .null])
        await d.emit("export:ready", ["v": 1, "jobRef": "cjob", "expiresAt": "2026-12-25T00:00:00.000Z"])
        #expect(d.notices.map(\.kind) == [.achievement, .success])
        #expect(d.notices.map(\.text) == ["New blitz high: 1520", "Your data export is ready"])
    }

    @Test("messages wait until the person is back") func away() async {
        let d = await Desk().signedIn()
        d.rig.connection.enterBackground()
        await d.emit("challenge:accepted", ["v": 1, "code": "ABCD1234", "gameRef": "cgame1", "by": ["displayName": "vera_b"]])
        #expect(d.notices.isEmpty)
        d.rig.connection.enterForeground()
        await settle()
        #expect(d.notices.count == 1)
    }

    @Test("events that cannot be used are dropped") func broken() async {
        let d = await Desk().signedIn()
        for name in UserNotice.events { await d.emit(name, [:]) }
        #expect(d.notices.isEmpty)
    }

    // MARK: What `me` holds

    @Test("a new membership counts at once, also for the socket") func entitlement() async throws {
        let d = Desk()
        d.session.signIn(.nonmember)
        d.events.start()
        await settle()
        #expect(!d.session.isMember)
        await d.emit("entitlement:changed", ["v": 1, "entitlement": try JSONValue(encoding: FixtureViewer.member.me!.entitlement), "subscriptionUpdatedAt": .null])
        #expect(d.session.isMember)
        #expect(d.rig.sent("session:refresh_token") == [["token": "token-2"]])
        await d.emit("entitlement:changed", ["v": 1, "entitlement": try JSONValue(encoding: FixtureViewer.nonmember.me!.entitlement)])
        #expect(!d.session.isMember)
        #expect(d.rig.tokens.fetched == 2)
    }

    @Test("the badges of the Train tab") func badges() async {
        let d = await Desk().signedIn()
        d.session.update { $0.badges = MeBadges(bankDue: 4, trainDot: true, weaknessReady: false) }
        await d.emit("bank:due_changed", ["v": 1, "bankDue": 0, "dueRaw": 0, "total": 12, "nextAt": .null])
        #expect(d.session.me?.badges == MeBadges(bankDue: 0, trainDot: false, weaknessReady: false))
        await d.emit("analysis:done", ["v": 1, "gameRef": "cgame1", "bankDue": .null])
        #expect(d.session.me?.badges?.bankDue == 0)
        await d.emit("analysis:done", ["v": 1, "gameRef": "cgame1", "bankDue": 2])
        #expect(d.session.me?.badges == MeBadges(bankDue: 2, trainDot: true, weaknessReady: false))
        await d.emit("mistakes:added", ["v": 1, "bankDue": 0])
        await d.emit("weakness:ready", ["v": 1, "bumped": true])
        #expect(d.session.me?.badges == MeBadges(bankDue: 0, trainDot: true, weaknessReady: true))
    }

    @Test("missed events: `me` and the notice are loaded again") func resync() async {
        let d = await Desk().signedIn()
        d.rig.server.drop()
        d.rig.server.useq += 3
        await d.rig.time.advance(3_000)
        #expect(d.session.refreshed == 1)
        #expect(d.system.refreshed == 1)
        await d.emit("system:notice", .null)
        await d.rig.time.advance(1_499)
        #expect(d.system.refreshed == 1)
        await d.rig.time.advance(1)
        #expect(d.system.refreshed == 2)
    }
}

@MainActor
@Suite("Who is online, and what runs")
struct PresenceTests {
    @MainActor
    final class Page {
        let rig = Rig()
        var tickets: [String?] = []
        var states: JSONValue = [["userRef": "cvera", "online": true, "activity": ["kind": "game", "gameRef": "cgame1", "label": "Blitz 5+3", "spectatable": true]]]
        private(set) var watch: PresenceWatch!

        init() {
            rig.server.answer = { [unowned self] c in c.name == "presence:watch" ? ["ok": true, "states": states] : ["ok": true] }
            watch = PresenceWatch(of: "cvera", ticket: "ticket-1", realtime: rig.connection) { [unowned self] in tickets.isEmpty ? nil : tickets.removeFirst() }
        }
    }

    @Test("the answer and the changes; hidden while the socket is down") func changes() async {
        let p = Page()
        p.watch.attach()
        await settle()
        #expect(p.rig.sent("presence:watch") == [["targets": [["userRef": "cvera", "ticket": "ticket-1"]]]])
        #expect(p.watch.presence == Presence(online: true, activity: .init(gameRef: "cgame1", label: "Blitz 5+3", spectatable: true)))
        p.rig.server.emit("presence:state", ["userRef": "csam", "online": false])
        p.rig.server.emit("presence:state", ["userRef": "cvera", "online": false])
        await settle()
        #expect(p.watch.presence == Presence(online: false, activity: nil))
        p.rig.server.drop()
        await settle()
        #expect(p.watch.presence == nil)
        await p.rig.time.advance(3_000)
        #expect(p.watch.presence?.online == true)
        p.watch.detach()
        await settle()
        #expect(p.rig.sent("presence:unwatch") == [["userRefs": ["cvera"]]])
        #expect(p.rig.connection.status == .idle)
    }

    @Test("a new ticket every nine minutes, also when the connection came back later") func tickets() async {
        let p = Page()
        p.tickets = ["ticket-2", "ticket-3", nil]
        p.watch.attach()
        await p.rig.time.advance(9 * 60_000)
        #expect(p.rig.sent("presence:watch").count == 2)
        #expect(p.rig.sent("presence:watch").last?["targets"]?.arrayValue?.first?["ticket"] == "ticket-2")
        p.rig.server.door = .broken
        p.rig.server.drop()
        await p.rig.time.advance(10 * 60_000)
        p.rig.server.door = .open
        await p.rig.time.advance(10_000)
        #expect(p.rig.sent("presence:watch").last?["targets"]?.arrayValue?.first?["ticket"] == "ticket-3")
        #expect(p.rig.sent("presence:watch").count == 3)
        // The person hides now: no ticket, no watch.
        await p.rig.time.advance(9 * 60_000)
        #expect(p.rig.sent("presence:watch").count == 3)
        p.watch.detach()
    }

    @Test("games to watch") func liveGames() async throws {
        let p = Page()
        p.rig.server.answer = { c in
            guard c.payload == ["timeClass": "blitz"] else { return ["ok": false, "code": "not_member"] }
            return [
                "ok": true,
                "games": [
                    ["ref": "cgame1", "mode": "ONLINE", "timeClass": "blitz", "tcLabel": "5+3", "white": ["name": "a", "rating": 1_500],
                        "black": ["name": "b", "rating": .null], "ply": 12, "spectators": 3, "startedAt": 5],
                    ["broken": true],
                ],
            ]
        }
        let hold = await p.rig.live()
        #expect(try await p.rig.connection.liveGames(.blitz).map(\.ref) == ["cgame1"])
        await #expect(throws: RealtimeError.self) { try await p.rig.connection.liveGames() }
        hold.release()
    }
}

@MainActor
@Suite("Fixture mode")
struct RealtimeFixturesTests {
    @Test("the stories of a scenario, on the real clock") func stories() async throws {
        let connection = RealtimeConnection.fixtures("member", arguments: [])
        let hold = connection.hold(.queue)
        try await until { connection.status == .live }
        #expect(abs(connection.serverClock.milliseconds - SocketScript.plannedStart) < 60_000)
        let ack = try await connection.command("queue:join", ["tc": "5+3", "position": "legend", "color": "random"])
        #expect(ack.isOK)
        hold.release()
    }

    @Test("a story with a name starts when its screen listens") func named() async throws {
        let connection = RealtimeConnection.fixtures("member", arguments: ["-RCSocket", "review-progress"])
        let hold = connection.hold(.review)
        try await until { connection.status == .live }
        var heard: [String] = []
        let ear = connection.on(["analysis:queued"]) { heard.append($0.name) }
        try await until { !heard.isEmpty }
        ear.cancel()
        hold.release()
    }

    @Test("the scenario without a network") func offline() async throws {
        let connection = RealtimeConnection.fixtures("offline", arguments: [])
        let hold = connection.hold(.user)
        await settle()
        #expect(connection.status == .offline)
        hold.release()
    }

    private func until(_ condition: () -> Bool) async throws {
        for _ in 0..<400 where !condition() { try await Task.sleep(for: .milliseconds(5)) }
        #expect(condition())
    }
}
