import RCChess
import RCData
import Testing

@testable import RCRealtime

/// Port of apps/web/features/tournaments/standings.test.ts. The order that is expected comes from sorting the whole field
/// by the rule of packages/domain/src/tournaments/ranking.ts.
@Suite("Arena standings")
struct ArenaStandingsTests {
    struct Player { var ref: String, score: Int, games: Int, join: Int }

    static func field(_ n: Int) -> [Player] { (0..<n).map { Player(ref: "p\($0)", score: (n - $0) * 2, games: 5, join: $0 + 1) } }

    static func ranked(_ field: [Player], before: [Player]? = nil) -> [StandingRow] {
        let old = before.map { ranked($0) }
        return field.sorted { ($1.score, $0.games, $0.join) < ($0.score, $1.games, $1.join) }.enumerated().map { i, p in
            TestArena.row(p.ref, rank: i + 1, before: old?.first { $0.player.ref == p.ref }?.rank, games: p.games, score: p.score)
        }
    }

    /// A game ends: the new field and the two rows the server sends.
    static func finish(_ field: [Player], _ a: Int, _ b: Int, _ points: (Int, Int)) -> ([Player], [StandingRow]) {
        var next = field
        next[a].score += points.0
        next[b].score += points.1
        next[a].games += 1
        next[b].games += 1
        return (next, ranked(next, before: field).filter { [field[a].ref, field[b].ref].contains($0.player.ref) })
    }

    private func refs(_ rows: some Collection<StandingRow>) -> [String?] { rows.map(\.player.ref) }

    @Test("a hundred games: the places shown are always the true ones") func randomGames() {
        var field = Self.field(30)
        var shown = TestArena.standings(Array(Self.ranked(field).prefix(20)), version: 7, total: 30)
        var seed = 42
        func random() -> Double {
            seed = (seed * 1_103_515_245 + 12_345) % (1 << 31)
            return Double(seed) / Double(1 << 31)
        }
        for version in 8..<108 {
            let a = Int(random() * 30)
            var b = Int(random() * 30)
            if a == b { b = (a + 1) % 30 }
            let r = random()
            let (next, changed) = Self.finish(field, a, b, r < 0.45 ? (2, 0) : r < 0.9 ? (0, 2) : (1, 1))
            field = next
            #expect(shown.apply(version: version, total: 30, changed: changed) == .applied)
            let truth = Self.ranked(field)
            #expect(refs(shown.rows) == refs(truth.prefix(shown.rows.count)))
            #expect(shown.rows.map(\.rank) == Array(1...shown.rows.count))
            #expect((18...20).contains(shown.rows.count))
            #expect(shown.version == version)
            if shown.rows.count < 20 { shown = TestArena.standings(Array(truth.prefix(20)), version: version, total: 30) }
        }
    }

    @Test("a repetition changes nothing; a gap has to be loaded") func order() {
        var s = TestArena.standings(Self.ranked(Self.field(5)), version: 12, total: 5)
        let before = s
        let changed = Self.finish(Self.field(5), 4, 0, (2, 0)).1
        #expect(s.apply(version: 12, total: 5, changed: changed) == .ignored)
        #expect(s.apply(version: 3, total: 5, changed: changed) == .ignored)
        #expect(s.apply(version: 14, total: 5, changed: changed) == .gap(version: 14))
        #expect(s == before)
    }

    @Test("nothing is invented below the loaded places") func prefix() {
        let field = Self.field(10)
        func apply(_ next: [Player], _ who: [String]) -> ArenaStandings {
            var s = TestArena.standings(Array(Self.ranked(field).prefix(4)), version: 1, total: 10)
            #expect(s.apply(version: 2, total: 10, changed: Self.ranked(next, before: field).filter { who.contains($0.player.ref!) }) == .applied)
            return s
        }
        var next = field
        next[0].score = 0
        next[9].score += 2
        let fallen = apply(next, ["p0", "p9"])
        #expect(refs(fallen.rows) == refs(Self.ranked(next).prefix(3)))
        #expect(fallen.lastRank == 3 && !fallen.isComplete)

        next = field
        next[9].score = 100
        #expect(refs(apply(next, ["p9", "p8"]).rows) == refs(Self.ranked(next).prefix(4)))
    }

    @Test("with everybody loaded, a late player's first game adds a row") func late() {
        var field = Self.field(4)
        var s = TestArena.standings(Self.ranked(field), version: 5, total: 4)
        field.append(Player(ref: "late", score: 2, games: 1, join: 5))
        field[3].games = 6
        #expect(s.apply(version: 6, total: 5, changed: Self.ranked(field).filter { ["late", "p3"].contains($0.player.ref) }) == .applied)
        #expect(refs(s.rows) == refs(Self.ranked(field)))
        #expect(s.isComplete && s.total == 5)
    }

    @Test("the next page adds only new players") func pages() throws {
        let all = Self.ranked(Self.field(6))
        var s = TestArena.standings(Array(all.prefix(3)), version: 1, total: 6)
        let page: JSONValue = ["version": 1, "total": 6, "rows": try JSONValue(encoding: Array(all.suffix(4)))]
        s.append(try page.decode(Standings.self))
        #expect(s.rows == all)
        #expect(s.row(of: "p4")?.rank == 5 && s.row(of: nil) == nil)
    }

    @Test("the own rank outside the loaded places") func shifted() {
        func rank(_ changed: StandingRow...) -> Int { ArenaStandings.shifted(40, of: "me", by: changed) }
        func row(_ ref: String, _ rank: Int, _ before: Int?) -> StandingRow { TestArena.row(ref, rank: rank, before: before) }
        #expect(rank(row("a", 38, 45)) == 41)
        #expect(rank(row("a", 44, 36)) == 39)
        #expect(rank(row("a", 10, 20), row("b", 60, 50)) == 40)
        #expect(rank(row("a", 12, nil)) == 41)
        #expect(rank(row("a", 39, 41), row("b", 41, 39)) == 40)
        #expect(rank(row("me", 33, 40), row("b", 41, 33)) == 33)
    }
}
