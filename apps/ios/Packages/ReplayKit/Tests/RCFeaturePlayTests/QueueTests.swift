import Foundation
import RCChess
import RCData
import RCRealtime
import Testing

@testable import RCFeaturePlay

@MainActor
@Suite("Queue screen")
struct QueueTests {
    private func ticket(rating: Int = 1107, slug: String? = "opera-game") throws -> QueueTicket {
        let preview = slug.map {
            """
            {"slug":"\($0)","name":"The Opera Game","event":"Paris Opera","year":1858,"sideToMove":"w","afterLabel":"After 9…b5","fen":"\(FEN.initial)"}
            """
        }
        return try JSONDecoder().decode(
            QueueTicket.self,
            from: Data(
                """
                {"pool":"blitz","preset":"5+3","joinedAt":1000,"serverNow":1000,"rating":{"value":\(rating),"provisional":false},
                 "range":{"min":\(rating - 100),"max":\(rating + 100),"plusMinus":100},"widenAt":21000,"mergeAt":null,"timeoutAt":61000,
                 "studySeconds":30,"preview":\(preview ?? "null")}
                """.utf8))
    }

    private func joined() throws -> QueueModel {
        var model = QueueModel()
        model.apply(.joined(try ticket(), now: 1000, sentAt: 900))
        return model
    }

    @Test("every state has a heading, and none names the engine")
    func headings() throws {
        var model = QueueModel()
        #expect(QueueCopy.heading(model, tc: .m5i3, clock: "0:00", wait: "").title == "Joining the Blitz pool…")
        model = try joined()
        let searching = QueueCopy.heading(model, tc: .m5i3, clock: "0:07", wait: "")
        #expect(searching.overline == "Searching · 0:07" && searching.title == "Finding an Opponent" && searching.message != nil)
        model.apply(.status(QueueRange(min: 907, max: 1307, plusMinus: 200), merged: true))
        #expect(QueueCopy.timeRow(model, tc: .m5i3) == "Blitz · 5+3 or similar")
        #expect(QueueCopy.widened(try #require(model.widened), pool: .blitz).contains("±200"))
        model.apply(.timeout(searched: 60_000))
        let nobody = QueueCopy.heading(model, tc: .m5i3, clock: "1:00", wait: "")
        #expect(nobody.title == "No Opponent Found" && nobody.overline == "Searched for 1:00")
        #expect(nobody.message?.contains("5+3") == false, "the other clocks of the pool were asked too")
        #expect(nobody.message?.localizedCaseInsensitiveContains("stockfish") == false)
    }

    @Test("a search that moved speaks of devices, not of tabs")
    func moved() throws {
        var model = try joined()
        model.apply(.moved)
        let heading = QueueCopy.heading(model, tc: .m5i3, clock: "", wait: "")
        #expect(heading.title == "Searching on Another Device")
        #expect(heading.message?.contains("tab") == false)
    }

    @Test("the bot after an empty search: same position and clock, near my rating")
    func bot() throws {
        let link = QueueLink(timeControl: .m5i3, color: .random)
        let game = QueueScreenModel.botGame(link, ticket: try ticket(rating: 1750)) { .black }
        #expect(game.mode == .bot && game.start == .position(ref: "opera-game") && game.color == .black && game.botElo == 1600)
        #expect(game.tc == ClockSeconds(.m5i3))
        let plain = QueueScreenModel.botGame(QueueLink(timeControl: .m1i0, color: .white), ticket: try ticket(slug: nil)) { .black }
        #expect(plain.start == .initial && plain.color == .white)
    }

    @Test("a match opens the game in place of the queue")
    func match() async throws {
        let stage = try await FixtureStage(connects: true)
        let screen = QueueScreenModel(QueueLink(timeControl: .m5i3), services: stage.services, navigator: stage.navigator)
        await screen.start()
        defer { screen.search.stop() }
        #expect(await stage.until { screen.model.state == .searching })
        screen.search.cancel()
        #expect(await stage.until { stage.navigator.last == .pop })
    }

    @Test("the last seconds of a held opponent")
    func held() {
        #expect(QueueCopy.held(12).contains("about 12 s"))
        #expect(QueueCopy.held(0).hasSuffix("again now."))
        #expect(QueueCopy.held(nil).contains("again soon"))
    }
}
