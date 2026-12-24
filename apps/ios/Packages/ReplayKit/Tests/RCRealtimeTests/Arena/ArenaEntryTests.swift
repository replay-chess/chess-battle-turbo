import RCChess
import RCData
import Testing

@testable import RCRealtime

/// Port of apps/web/features/tournaments/arenaStore.test.ts.
@Suite("The person in an arena")
struct ArenaEntryTests {
    static let start: Milliseconds = 1_793_563_200_000
    static let opponent = TestArena.person("cmblack", rating: 1_212)
    private let T = Self.start

    private func paired(_ at: Milliseconds) -> ArenaEntry.Event {
        .paired(gameRef: "cmgame", side: .white, opponent: Self.opponent, positionLabel: "Morphy vs Duke Karl, Paris 1858", at: at)
    }
    private func run(_ events: ArenaEntry.Event..., from: ArenaEntry = ArenaEntry()) -> ArenaEntry { events.reduce(into: from) { $0.apply($1) } }

    @Test("idle, searching, matched, in the game, idle") func whole() {
        var e = run(.find(now: T))
        #expect(e.state == .searching && e.isPending)
        e.apply(.found(since: T + 40, keepsSince: false))
        #expect(e.state == .searching && !e.isPending && e.since == T + 40)
        e.apply(paired(T + 7_000))
        #expect(e.state == .matched && e.opensAt == T + 12_000 && e.since == T + 40)
        #expect(e.opponent == Self.opponent && e.side == .white)
        e.apply(.inGame(ref: "cmgame", isReport: false))
        #expect(e.state == .inGame && e.gameRef == "cmgame" && e.side == .white)
        e.apply(.gameEnded)
        #expect(e == ArenaEntry())
    }

    @Test("the server's report of the paired game leaves the card alone") func report() {
        let m = run(.find(now: T), paired(T + 7_000))
        #expect(run(.inGame(ref: "cmgame", isReport: true), from: m) == m)
        #expect(run(.watched(.init(searchingSince: nil, gameRef: "cmgame")), from: m) == m)
        let other = run(.inGame(ref: "cmother", isReport: true), from: m)
        #expect(other.state == .inGame && other.gameRef == "cmother" && other.opponent == nil)
        #expect(run(.inGame(ref: "cmgame", isReport: false), from: m).state == .inGame)
        #expect(run(.gameEnded, from: m) == ArenaEntry())
    }

    @Test("cancel, a refusal, and a second search") func cancel() {
        let s = run(.find(now: T))
        #expect(run(.cancel, from: s) == ArenaEntry())
        #expect(run(.findFailed, from: s) == ArenaEntry())
        #expect(run(.find(now: T + 5), from: s) == s)
        let g = run(.inGame(ref: "cmgame", isReport: false))
        #expect(run(.find(now: T), from: g) == g)
        #expect(run(.cancel, from: g) == g)
    }

    @Test("a search that ended by itself says why, once") func ended() {
        let s = run(.find(now: T), .found(since: T, keepsSince: false))
        for reason in [ArenaEntry.Banner.ended, .moved, .removed, .left] {
            let e = run(.searchEnded(reason), from: s)
            #expect(e.state == .idle && e.banner == reason)
            #expect(run(.find(now: T + 9), from: e).banner == nil)
            #expect(run(.dismissBanner, from: e) == ArenaEntry())
        }
        #expect(run(.searchEnded(nil), from: s) == ArenaEntry())
        #expect(run(.searchEnded(.moved)) == ArenaEntry())
    }

    @Test("a search the server forgot goes on with its time") func forgotten() {
        let s = run(.find(now: T), .found(since: T + 10, keepsSince: false))
        let nothing = ArenaEntry.Mine()
        #expect(s.isForgotten(by: nothing))
        #expect(!s.isForgotten(by: ArenaEntry.Mine(searchingSince: T + 10)))
        #expect(!s.isForgotten(by: nil))
        #expect(!ArenaEntry().isForgotten(by: nothing))
        let synced = run(.watched(nothing), from: s)
        #expect(synced == s)
        #expect(run(.found(since: T + 95_000, keepsSince: true), from: synced).since == T + 10)
    }

    @Test("what the server says counts") func watched() {
        let other = run(.watched(.init(searchingSince: T - 30_000)))
        #expect(other.state == .searching && other.since == T - 30_000)
        let playing = run(.watched(.init(gameRef: "cmgame")))
        #expect(playing.state == .inGame && playing.gameRef == "cmgame")
        #expect(run(.watched(.init()), from: playing) == ArenaEntry())
        #expect(run(.watched(nil), from: run(.find(now: T))) == ArenaEntry())
    }
}

/// A small arena for tests.
enum TestArena {
    static func person(_ ref: String, rating: Int? = 1_200) -> TournamentPerson {
        try! JSONValue.object([
            "ref": .string(ref), "username": .string(ref), "displayName": .string(ref), "initials": "AA", "avatarUrl": .null,
            "rating": rating.map { .int(Int64($0)) } ?? .null,
        ]).decode(TournamentPerson.self)
    }

    static func row(_ ref: String, rank: Int, before: Int?, games: Int = 1, score: Int = 2) -> StandingRow {
        try! JSONValue.object([
            "rank": .int(Int64(rank)), "prevRank": before.map { .int(Int64($0)) } ?? .null,
            "player": try! JSONValue(encoding: person(ref)), "games": .int(Int64(games)), "score": .int(Int64(score)), "w": 0, "d": 0, "l": 0,
            "streak": 0, "fire": false,
        ]).decode(StandingRow.self)
    }

    static func standings(_ rows: [StandingRow], version: Int, total: Int) -> ArenaStandings {
        ArenaStandings(try! JSONValue.object([
            "version": .int(Int64(version)), "total": .int(Int64(total)), "rows": try! JSONValue(encoding: rows),
        ]).decode(Standings.self))
    }
}
