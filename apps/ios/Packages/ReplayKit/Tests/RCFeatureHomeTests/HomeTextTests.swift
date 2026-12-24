import Foundation
import RCChess
import RCRealtime
import Testing

@testable import RCData
@testable import RCFeatureHome

/// Home as the fixtures have it, changed for one test.
@MainActor
private func home(_ scenario: String = "member-default", _ change: (inout Home) -> Void = { _ in }) async throws -> Home {
    let services = try await AppServices.loadedFixtures(scenario)
    var home = try await services.api.value(.home())
    change(&home)
    return home
}

@MainActor
@Suite("Home's words")
struct HomeTextTests {
    @Test("the greeting and the pills")
    func header() async throws {
        let member = try await home()
        #expect(HomeText.greeting(member) == "Good evening, knightowl_88.")
        #expect(HomeText.pills(member) == ["Rapid 1195", "13 games this week"])
        #expect(HomeText.pills(try await home { $0.stats.gamesThisWeek = 1; $0.stats.ratingLabel = nil }) == ["1 game this week"])
        let new = try await home("empty")
        #expect(HomeText.greeting(new) == "Welcome, knightowl_88.")
        #expect(HomeText.pills(new).isEmpty)
    }

    @Test("the sentence of the last game")
    func sentence() async throws {
        var next = try #require(try await home().continue)
        next.openingName = "Two Knights Defence"
        #expect(HomeText.sentence(next) == "Two Knights Defence vs tal_fan_77 (1220). You lost on move 27. The coach found 3 moments; the first is on the board.")
        #expect(HomeText.boardLabel(next) == "Your game vs tal_fan_77, before move 17. White to move.")
        next.keyMomentCount = 1
        #expect(HomeText.sentence(next).hasSuffix("The coach found 1 moment; it is on the board."))
        next.openingName = nil
        next.opponentRating = nil
        next.result = .draw
        #expect(HomeText.sentence(next).hasPrefix("Your game vs tal_fan_77. Drawn on move 27."))
        next.kind = .clean
        #expect(HomeText.sentence(next).hasSuffix("Clean game · accuracy 77."))
        next.accuracy = nil
        #expect(HomeText.sentence(next).hasSuffix("Clean game."))
        #expect(HomeText.title(next) == "A Clean Game" && HomeText.button(next) == "Open Review")
        next.kind = .analysing
        next.analysis = .init(status: .queued, done: 0, total: 38)
        #expect(HomeText.sentence(next).hasSuffix("Analysing · queued."))
        next.analysis = .init(status: .running, done: 13, total: 37)
        #expect(HomeText.sentence(next).hasSuffix("Analysing · 7 of 19 moves."))
        next.analysis = .init(status: .running, done: 0, total: 38)
        #expect(HomeText.moves(next.analysis)?.done == 1)
    }

    @Test("the line of the Mistake Bank, first match wins")
    func bankLine() async throws {
        #expect(HomeText.bankLine(try await home("empty")) == "Mistakes from your games land here as puzzles.")
        #expect(HomeText.bankLine(try await home { $0.bank.due = 0 }) == "Nothing due. Next batch tomorrow at 04:00.")
        #expect(HomeText.bankLine(try await home { $0.bank.due = 0; $0.bank.nextBatch?.whenLabel = nil }) == "Nothing due. Next batch at 04:00.")
        #expect(HomeText.bankLine(try await home { $0.bank.due = 0; $0.bank.nextBatch = nil }) == "Nothing due.")
        #expect(HomeText.bankLine(try await home()) == "Missed threats is your top weakness (10 in bank).")
        #expect(HomeText.bankLine(try await home { $0.bank.topTheme?.source = "theme" }) == "Missed threats is your most common mistake (10 in bank).")
        let phase = try await home {
            $0.bank.topTheme?.source = "phase"
            $0.bank.topTheme?.label = "Middlegame"
            $0.bank.topTheme?.n = 1
        }
        #expect(HomeText.bankLine(phase) == "1 of your 81 bank positions is from the middlegame.")
        #expect(HomeText.bankLine(try await home { $0.bank.topTheme = nil }) == "81 positions in your bank.")
    }

    @Test("the button of the Mistake Bank")
    func bankButton() async throws {
        #expect(HomeText.bankButton(try await home("empty")) == .howItWorks)
        #expect(HomeText.bankButton(try await home()).title == "Review 10 · About 8 min")
        #expect(HomeText.bankButton(try await home { $0.bank.due = 1 }).title == "Review 1 · About 1 min")
        #expect(HomeText.bankButton(try await home { $0.bank.due = 0 }).title == "Open Mistake Bank")
    }

    @Test("an import's time")
    func importing() {
        func note(_ seconds: Int?) -> String { HomeText.importNote(.init(provider: .chesscom, imported: 212, total: 480, etaSec: seconds)) }
        #expect(HomeText.importTitle(.init(provider: .lichess, imported: 212, total: 480, etaSec: nil)) == "Importing 212 / 480 games")
        #expect(HomeText.importTitle(.init(provider: .lichess, imported: 12, total: nil, etaSec: nil)) == "Importing 12 games")
        #expect(note(nil) == "Chess.com")
        #expect(note(59) == "Chess.com · less than a minute left")
        #expect(note(130) == "Chess.com · about 2 min left")
        #expect(note(7300) == "Chess.com · about 2 h left")
    }

    @Test("the week")
    func week() async throws {
        let member = try await home()
        #expect(HomeText.weekLine(member.week) == "13 games · 18 puzzles")
        #expect(HomeText.weekNote(member) == "Rapid 1210 → 1195 since Monday.")
        let new = try await home("empty")
        #expect(HomeText.weekLine(new.week) == "No games yet")
        #expect(HomeText.weekNote(new) == "Play once to start your streak.")
        #expect(HomeText.weekLine(try await home { $0.week.games = 1; $0.week.puzzles = 1 }.week) == "1 game · 1 puzzle")
    }
}

@MainActor
@Suite("Home's events")
struct HomeModelTests {
    private func model(_ change: (inout Home) -> Void) async throws -> HomeModel {
        let model = HomeModel(try await AppServices.loadedFixtures("member-default"))
        await model.home.load()
        model.home.edit(change)
        return model
    }

    @Test("analysis goes forward only, and only for the game on the card")
    func analysis() async throws {
        let model = try await model {
            $0.continue?.kind = .analysing
            $0.continue?.analysis = .init(status: .queued, done: 0, total: 54)
        }
        let ref = try #require(model.home.value?.continue?.gameRef)
        func progress(_ ref: String, _ done: Int) {
            model.received(RealtimeEvent(name: "analysis:progress", payload: ["gameRef": .string(ref), "gradedPlies": .int(Int64(done)), "totalPlies": 54]))
        }
        progress("cother", 20)
        #expect(model.home.value?.continue?.analysis.done == 0)
        progress(ref, 20)
        progress(ref, 12)
        #expect(model.home.value?.continue?.analysis == .init(status: .running, done: 20, total: 54))
    }

    @Test("an import counts up and goes away")
    func importing() async throws {
        let model = try await model { $0.import = .init(provider: .chesscom, imported: 100, total: 480, etaSec: 90) }
        model.received(RealtimeEvent(name: "import:progress", payload: ["provider": "chesscom", "imported": 212, "total": 480]))
        #expect(model.home.value?.import?.imported == 212)
        model.received(RealtimeEvent(name: "import:progress", payload: ["provider": "lichess", "imported": 400]))
        #expect(model.home.value?.import?.imported == 212)
        model.received(RealtimeEvent(name: "import:finished", payload: [:]))
        #expect(model.home.value?.import == nil)
    }

    @Test("the number of due cards follows at once")
    func due() async throws {
        let model = try await model { _ in }
        model.received(RealtimeEvent(name: "bank:due_changed", payload: ["bankDue": 7]))
        #expect(model.home.value?.bank.due == 7)
    }
}
