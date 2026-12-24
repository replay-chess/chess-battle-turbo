import Foundation
import RCChess
import RCData
import Testing

@testable import RCRealtime

/// The room and the searches on the real connection (after apps/web/features/tournaments/useTournamentRoom.test.ts).
@MainActor
@Suite("Arena rooms")
struct ArenaRoomTests {
    static let slug = "christmas-eve-arena"

    @MainActor
    final class Arena {
        let rig: Rig
        let room: ArenaRoom
        var reloads: [ArenaRoom.Reload] = []
        var outcomes: [ArenaRoom.Outcome] = []
        var answers: [String: JSONValue] = [:]
        var store: ArenaStore { rig.connection.arenas }
        var entry: ArenaEntry { room.entry }

        init(mode: ArenaRoom.Mode = .arena, me: String? = "me", scripts: [SocketScript] = []) {
            rig = Rig(scripts: scripts)
            room = ArenaRoom(ArenaRoomTests.slug, mode: mode, myRef: me, realtime: rig.connection, random: { 0.5 })
            room.onReload = { [unowned self] in reloads.append($0) }
            room.onOutcome = { [unowned self] in outcomes.append($0) }
            answers["tournament:watch"] = [
                "ok": true, "standingsVersion": 47, "liveCount": 9, "topBoard": .null, "me": ["searching": .null, "inGameRef": .null],
            ]
            guard scripts.isEmpty else { return }
            rig.server.answer = { [unowned self] c in
                if let answer = answers[c.name] { return answer }
                return c.name == "tournament:find_match" ? ["ok": true, "since": .int(Int64(rig.time.nowMs))] : ["ok": true]
            }
        }

        func attach() async {
            room.attach()
            await settle()
        }

        func emit(_ name: String, _ fields: [String: JSONValue], forUser: Bool = false) async {
            rig.server.emit(
                "tournament:\(name)", .object(fields.merging(["slug": .string(ArenaRoomTests.slug), "at": .int(Int64(rig.time.nowMs))]) { a, _ in a }),
                forUser: forUser)
            await settle()
        }

        func pair() async {
            await emit(
                "paired", ["gameRef": "cgame1", "color": "b", "opponent": try! JSONValue(encoding: TestArena.person("rival")), "positionLabel": "x"],
                forUser: true)
        }
    }

    static func seeded(_ names: [String]) -> [TournamentParticipant] {
        names.enumerated().map { i, name in
            try! JSONValue.object([
                "player": try! JSONValue(encoding: TestArena.person(name)), "seed": .int(Int64(i + 1)), "joinedAt": "2026-12-24T18:00:00.000Z", "tags": [],
            ]).decode(TournamentParticipant.self)
        }
    }

    static func mine(seed: Int = 3, row: StandingRow? = nil) -> MyTournament {
        try! JSONValue.object([
            "participant": true, "isHost": false, "canLeave": true, "seed": .int(Int64(seed)), "of": 4,
            "row": row.map { try! JSONValue(encoding: $0) } ?? .null, "state": "idle", "currentGameRef": .null, "inviteUrl": .null,
            "accessCode": .null, "entitled": true,
        ]).decode(MyTournament.self)
    }

    @Test("watching: the hold, the answer, and the end") func watch() async {
        let a = Arena()
        await a.attach()
        #expect(a.rig.sent("tournament:watch") == [["slug": .string(Self.slug)]])
        #expect(a.rig.connection.status == .live)
        a.room.detach()
        await settle()
        #expect(a.rig.sent("tournament:unwatch").count == 1)
        #expect(a.rig.connection.status == .idle)
    }

    @Test("an arena that is gone: the snapshot decides; another refusal is nothing") func gone() async {
        let a = Arena()
        a.answers["tournament:watch"] = ["ok": false, "code": "not_found"]
        await a.attach()
        #expect(a.reloads == [.snapshot])
        let b = Arena()
        b.answers["tournament:watch"] = ["ok": false, "code": "rate_limited"]
        await b.attach()
        #expect(b.reloads.isEmpty)
        a.room.detach()
        b.room.detach()
    }

    @Test("newer standings after a reconnect are loaded once, spread over two seconds") func versions() async {
        let a = Arena()
        a.room.standings = TestArena.standings([TestArena.row("a", rank: 1, before: nil)], version: 40, total: 1)
        await a.attach()
        await a.rig.time.advance(999)
        #expect(a.reloads.isEmpty)
        await a.rig.time.advance(1)
        #expect(a.reloads == [.standings(minVersion: 47)])
        a.room.standings = TestArena.standings([TestArena.row("a", rank: 1, before: nil)], version: 47, total: 1)
        a.rig.server.drop()
        await a.rig.time.advance(5_000)
        #expect(a.rig.sent("tournament:watch").count == 2)
        #expect(a.reloads.count == 1)
        a.room.detach()
    }

    @Test("find a match: paired, and the game opens after five seconds") func pairing() async {
        let a = Arena()
        await a.attach()
        #expect(await a.room.find() == .searching)
        #expect(a.entry.state == .searching && a.store.searching == Self.slug)
        await a.rig.time.advance(7_000)
        await a.pair()
        #expect(a.entry.state == .matched && a.entry.side == .black && a.store.searching == nil)
        await a.emit("game_started", ["gameRef": "cgame1", "whiteRef": "rival", "blackRef": "me", "liveCount": 10])
        #expect(a.entry.state == .matched)
        await a.rig.time.advance(4_900)
        #expect(a.outcomes.isEmpty)
        await a.rig.time.advance(200)
        #expect(a.outcomes == [.open(gameRef: "cgame1")])
        #expect(a.entry.state == .inGame)
        await a.emit("game_ended", ["gameRef": "cgame1", "liveCount": 9])
        #expect(a.entry.state == .idle)
        #expect(a.reloads == [.me])
        a.room.detach()
    }

    @Test("a refusal takes the search back and says why") func refusals() async {
        let a = Arena()
        await a.attach()
        a.answers["tournament:find_match"] = ["ok": false, "code": "not_member", "reason": "trial_used"]
        #expect(await a.room.find() == .refused(.notMember, reason: "trial_used", gameRef: nil, retryAfterMs: nil))
        #expect(a.entry.state == .idle)
        a.answers["tournament:find_match"] = ["ok": false, "code": "already_in_game", "gameRef": "cgame9"]
        #expect(await a.room.find() == .refused(.alreadyInGame, reason: nil, gameRef: "cgame9", retryAfterMs: nil))
        a.room.detach()
        await settle()
        #expect(await a.store.find(Self.slug) == .notConnected)
        #expect(a.entry.state == .idle)
    }

    @Test("cancel; the search keeps the connection only while it runs") func cancel() async {
        let a = Arena()
        await a.attach()
        await a.room.find()
        a.room.detach()
        await settle()
        #expect(a.rig.connection.status == .live)
        a.store.cancel(Self.slug)
        await settle()
        #expect(a.rig.sent("tournament:cancel_search").count == 1)
        #expect(a.rig.connection.status == .idle)
    }

    @Test("a search the server forgot is sent again with its time", arguments: [true, false]) func again(withScreen: Bool) async {
        let a = Arena()
        await a.attach()
        await a.room.find()
        let since = a.entry.since
        if !withScreen { a.room.detach() }
        await a.rig.time.advance(20_000)
        a.rig.server.drop()
        await a.rig.time.advance(3_000)
        #expect(a.rig.sent("tournament:find_match").count == 2)
        #expect(a.entry.state == .searching && !a.entry.isPending && a.entry.since == since)
        a.store.cancel(Self.slug)
        a.room.detach()
    }

    @Test("the background ends a search and says so; a game that was made anyway opens on return") func background() async {
        let a = Arena()
        await a.attach()
        await a.room.find()
        a.rig.connection.enterBackground()
        await settle()
        #expect(a.rig.sent("tournament:cancel_search").count == 1)
        #expect(a.entry.state == .idle && a.entry.banner == .left)
        a.rig.connection.suspend()
        a.rig.time.jump(60_000)
        a.answers["tournament:watch"] = [
            "ok": true, "standingsVersion": 47, "liveCount": 9, "topBoard": .null, "me": ["searching": .null, "inGameRef": "cgame1"],
        ]
        a.rig.connection.enterForeground()
        await settle()
        #expect(a.outcomes == [.open(gameRef: "cgame1")])
        a.room.detach()
    }

    @Test("the card does not open a game behind the person's back") func hidden() async {
        let a = Arena()
        await a.attach()
        await a.room.find()
        await a.pair()
        a.rig.connection.enterBackground()
        await a.rig.time.advance(8_000)
        #expect(a.outcomes.isEmpty)
        a.rig.connection.enterForeground()
        await a.rig.time.advance(0)
        #expect(a.outcomes == [.open(gameRef: "cgame1")])
        a.room.detach()
    }

    @Test("a new player takes a seed; everybody below moves") func seeds() async {
        let a = Arena(me: "ellie")
        a.room.participants = Self.seeded(["ann", "lucena", "ellie", "philidor"])
        a.room.me = Self.mine()
        await a.attach()
        let bob: JSONValue = try! JSONValue(encoding: TestArena.person("bob"))
        await a.emit("player_joined", ["player": bob, "seed": 2, "count": 5, "joinOrder": 5])
        await a.emit("player_joined", ["player": bob, "seed": 2, "count": 5, "joinOrder": 5])
        #expect(a.room.participants?.map(\.player.displayName) == ["ann", "bob", "lucena", "ellie", "philidor"])
        #expect(a.room.participants?.map(\.seed) == [1, 2, 3, 4, 5])
        #expect(a.room.me?.seed == 4 && a.room.me?.of == 5)
        #expect(a.room.justJoined["bob"] != nil)
        await a.emit("player_left", ["playerRef": "lucena", "count": 4])
        #expect(a.room.participants?.map(\.player.displayName) == ["ann", "bob", "ellie", "philidor"])
        #expect(a.room.participants?.map(\.seed) == [1, 2, 3, 4])
        #expect(a.room.me?.seed == 3 && a.room.me?.of == 4)
        a.room.detach()
    }

    @Test("the standings follow, and the own row with them") func delta() async throws {
        let rows = (1...12).map { TestArena.row("p\($0)", rank: $0, before: nil) }
        let a = Arena(me: "p12")
        a.room.standings = TestArena.standings(rows, version: 47, total: 31)
        a.room.me = Self.mine(row: rows[11])
        await a.attach()
        let changed = [TestArena.row("p12", rank: 2, before: 12, score: 30), TestArena.row("p2", rank: 3, before: 2)]
        await a.emit("standings_delta", ["version": 48, "of": 31, "rows": try JSONValue(encoding: changed)])
        #expect(a.room.standings?.version == 48)
        #expect(a.room.standings?.rows[1].player.ref == "p12")
        #expect(a.room.me?.row?.rank == 2 && a.room.me?.row?.score == 30)
        await a.emit("standings_delta", ["version": 50, "of": 31, "rows": try JSONValue(encoding: changed)])
        #expect(a.reloads == [.standings(minVersion: 50)])
        a.room.detach()
    }

    @Test("the start, a delay, the end, a cancellation told twice") func phases() async {
        let a = Arena()
        await a.attach()
        await a.emit("updated", ["fields": ["startsAt"], "delayed": true, "startsAt": 5])
        await a.emit("started", ["startedAt": 5, "endsAt": 6, "lateJoinUntil": 6])
        #expect(a.room.delayedTo == 5)
        #expect(a.reloads == [.snapshot, .snapshot, .me])
        await a.emit("ended", ["finalVersion": 3])
        await a.emit("cancelled", ["reason": "not_enough_players"])
        await a.emit("cancelled", ["reason": "not_enough_players"], forUser: true)
        #expect(a.outcomes == [.ended(isInGame: false), .cancelled(reason: "not_enough_players")])
        a.room.detach()
    }

    @Test("the strip hears three events and never opens a game") func strip() async {
        let a = Arena(mode: .strip)
        await a.attach()
        await a.pair()
        await a.emit("ended", ["finalVersion": 3])
        await a.rig.time.advance(10_000)
        #expect(a.entry.state == .matched)
        #expect(a.outcomes.isEmpty)
        #expect(a.reloads == [.snapshot])
        a.room.detach()
    }

    @Test("another arena's events are not ours") func other() async {
        let a = Arena()
        await a.attach()
        await a.emit("ended", ["slug": "other", "finalVersion": 3])
        #expect(a.outcomes.isEmpty)
        a.room.detach()
    }

    @Test("the Christmas Eve Arena, from the fixtures") func story() async throws {
        let services = try await AppServices.loadedFixtures("member")
        let a = Arena(me: services.session.me?.user.ref, scripts: try Scripts.all())
        a.room.snapshot = try await services.api.value(.tournament(Self.slug))
        a.room.me = try await services.api.value(.myTournament(Self.slug))
        a.room.standings = ArenaStandings(try await services.api.value(.standings(Self.slug)))
        #expect(a.room.standings?.version == 47)
        await a.attach()
        await a.rig.time.advance(50)
        #expect(a.room.topBoard?.moveNo == 14)
        await a.rig.time.advance(4_000)
        #expect(a.room.topBoard?.moveNo == 15)
        #expect(a.room.standings?.version == 48)
        async let found = a.room.find()
        await a.rig.time.advance(50)
        #expect(await found == .searching)
        await a.rig.time.advance(7_100)
        #expect(a.entry.state == .matched)
        #expect(a.entry.opponent?.displayName == "e4_enjoyer")
        #expect(a.room.snapshot?.tournament.liveGames == 10)
        await a.rig.time.advance(5_000)
        #expect(a.outcomes == [.open(gameRef: "cmy5zdy7xl5f7lgyaj7a71j4l")])
        a.room.detach()
    }
}
