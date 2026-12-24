import Foundation
import RCChess
import RCData
import Testing

@testable import RCFeatureTournaments

@MainActor
@Suite("Arena rules")
struct ArenaRulesTests {
    private func card(_ slug: String, _ tab: TournamentListTab) async throws -> TournamentCard {
        let stage = try await FixtureStage()
        return try #require(try await stage.services.api.value(.tournaments(tab)).items.first { $0.slug == slug })
    }

    @Test("the phase goes on after the server's answer")
    func phase() async throws {
        let lobby = try await card("immortal-game-night", .upcoming)
        #expect(lobby.phase(at: lobby.lobbyOpensAt.addingTimeInterval(-1)) == .upcoming)
        #expect(lobby.phase(at: lobby.lobbyOpensAt) == .lobby)
        #expect(lobby.phase(at: lobby.startsAt.addingTimeInterval(60)) == .lobby)
        #expect(lobby.nextChange(after: lobby.lobbyOpensAt) == lobby.startsAt)
        let live = try await card("christmas-eve-arena", .live)
        let end = try #require(live.endsAt)
        #expect(live.phase(at: end.addingTimeInterval(-1)) == .live)
        #expect(live.phase(at: end) == .finishing)
        #expect(live.nextChange(after: end) == nil)
    }

    @Test("who may still join")
    func joinState() async throws {
        var lobby = try await card("immortal-game-night", .upcoming)
        #expect(lobby.joinState(at: lobby.startsAt.addingTimeInterval(-600)) == .open)
        #expect(lobby.joinState(at: lobby.startsAt.addingTimeInterval(-599)) == .startingSoon)
        lobby.players = 32
        #expect(lobby.joinState(at: lobby.startsAt.addingTimeInterval(-900)) == .full)
        lobby.phase = .cancelled
        #expect(lobby.joinState(at: lobby.startsAt) == .cancelled)
        var live = try await card("christmas-eve-arena", .live)
        let last = try #require(live.lateJoinUntil)
        #expect(live.joinState(at: last.addingTimeInterval(-1)) == .lateEntry)
        #expect(live.joinState(at: last) == .closed)
        live.lateJoinUntil = nil
        #expect(live.lateEntryEnds == live.endsAt?.addingTimeInterval(-600))
    }

    @Test("the positions share the arena's time")
    func positions() async throws {
        let stage = try await FixtureStage()
        let arena = try await stage.services.api.value(.tournament("christmas-eve-arena")).tournament
        #expect(arena.positions.count == 2)
        #expect(arena.position(at: arena.startsAt.addingTimeInterval(-5))?.order == 0)
        #expect(arena.position(at: arena.startsAt.addingTimeInterval(1799))?.order == arena.positions[0].order)
        #expect(arena.position(at: arena.startsAt.addingTimeInterval(1800))?.order == arena.positions[1].order)
        #expect(arena.position(at: arena.startsAt.addingTimeInterval(9000))?.order == arena.positions[1].order)
    }

    @Test("the person's arenas are marked, and one by invitation comes in at its time")
    func merging() async throws {
        let stage = try await FixtureStage()
        let cards = try await stage.services.api.value(.tournaments(.upcoming)).items
        let mine = try await stage.services.api.value(.myTournaments()).items
        let now = stage.services.clock.now
        let rows = ArenaRow.merged(cards, mine: mine, tab: .upcoming, now: now)
        #expect(rows.count == cards.count + 1)
        #expect(rows.first { $0.id == "owls-and-friends" }?.card.visibility == .invite)
        #expect(rows.first { $0.id == "boxing-day-blitz" }?.isMine == true)
        #expect(rows.first { $0.id == "endgame-evening" }?.isMine == false)
        #expect(rows.map(\.card.startsAt) == rows.map(\.card.startsAt).sorted())
        #expect(ArenaRow.merged(cards, mine: [], tab: .upcoming, now: now).map(\.id) == cards.map(\.slug))
    }

    @Test(
        "a code, or any link to an arena, opens its invitation",
        arguments: [
            ("wesaej5y", AppRoute.tournamentInvite(code: "WESAEJ5Y")),
            ("  WESAEJ5Y \n", .tournamentInvite(code: "WESAEJ5Y")),
            ("https://replaychess.example.com/join-tournament/WESAEJ5Y", .tournamentInvite(code: "WESAEJ5Y")),
            ("replaychess.example.com/join-tournament/WESAEJ5Y", .tournamentInvite(code: "WESAEJ5Y")),
            ("/t/boxing-day-blitz", .tournament(slug: "boxing-day-blitz")),
            ("/t/boxing-day-blitz/join", .tournamentJoin(slug: "boxing-day-blitz")),
        ])
    func inviteText(_ text: String, _ route: AppRoute) {
        #expect(InviteText.route(text, router: router) == route)
    }

    @Test("other texts are not an invitation", arguments: ["", "   ", "hello", "WESAEJ5", "https://example.org/join-tournament/WESAEJ5Y", "/play"])
    func noInvite(_ text: String) { #expect(InviteText.route(text, router: router) == nil) }

    private var router: LinkRouter {
        LinkRouter(base: URL(string: "https://replaychess.example.com")!, hosts: ["replaychess.example.com"], schemes: ["replaychess"])
    }

    @Test("the access code of an invite link")
    func accessCode() {
        #expect(InviteText.code(in: "https://replaychess.example.com/join-tournament/WESAEJ5Y?i=kn8.4T7QHW") == "WESAEJ5Y")
        #expect(InviteText.code(in: "https://replaychess.example.com/t/owls") == nil)
        #expect(InviteText.code(in: nil) == nil)
    }

    @Test("ordinals, places and times")
    func words() {
        #expect([1, 2, 3, 4, 11, 12, 13, 21, 102, 111].map(ArenaCopy.ordinal) == ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "102nd", "111th"])
        #expect(ArenaCopy.places(31, cap: 32) == "31 of 32 players · 1 place left")
        #expect(ArenaCopy.places(32, cap: 32) == "32 of 32 players · no places left")
        #expect(ArenaCopy.places(1, cap: nil) == "1 player")
        #expect(ArenaCopy.startsIn(0) == "Started")
        #expect(ArenaCopy.startsIn(252_000) == "4:12")
        #expect(ArenaCopy.startsIn(8_040_000) == "2h 14m")
        #expect(ArenaCopy.startsIn(3 * 86_400_000) == "3 days")
        #expect(ArenaCopy.countdown(1_122_000) == "18:42")
        #expect(ArenaCopy.countdown(7_509_000) == "2:05:09")
        #expect(ArenaCopy.countdown(-5) == "0:00")
    }

    @Test("a start reads like on the web")
    func start() throws {
        let zone = try #require(TimeZone(identifier: "UTC"))
        let now = Date(timeIntervalSince1970: 1_798_137_000)  // 2026-12-24 18:30
        #expect(ArenaCopy.start(now.addingTimeInterval(3600), now: now, zone: zone) == "Today 19:30")
        #expect(ArenaCopy.start(now.addingTimeInterval(86_400), now: now, zone: zone) == "Tomorrow 18:30")
        #expect(ArenaCopy.start(now.addingTimeInterval(2 * 86_400), now: now, zone: zone) == "Sat 26 Dec · 18:30")
        #expect(ArenaCopy.day(now, zone: zone) == "24 Dec")
    }
}
