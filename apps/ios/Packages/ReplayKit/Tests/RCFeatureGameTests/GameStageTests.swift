import Foundation
import RCBoard
import RCChess
import RCData
import RCRealtime
import Testing

@testable import RCFeatureGame

@MainActor
@Suite("The game screen's model")
struct GameStageTests {
    private func move(_ uci: String) -> BoardEvent {
        let move = UCIMove(uci)!
        return .move(BoardMove(from: move.from, to: move.to))
    }

    private func services(_ scenario: String = "member-default", engine: any EngineProtocol = ScriptedEngine()) async throws -> AppServices {
        let data = try FixtureData(scenario, config: .placeholder, speed: 1000)
        await data.started()
        return AppServices(data, engine: engine)
    }

    private func stage(_ ref: String, _ services: AppServices) async throws -> GameStage {
        let loader = GameLoader(ref: ref, services: services)
        await loader.load()
        return try #require(loader.stage)
    }

    // MARK: Opening

    @Test("a second question while the game is on its way does not make a second game")
    func loadsOnce() async throws {
        let services = AppServices.fixtures("member-default")
        let loader = GameLoader(ref: "cmf8klfshmvb3n26ffkbl678w", services: services)
        func ask() -> Task<GameStage?, Never> {
            Task {
                await loader.load()
                return loader.stage
            }
        }
        let (first, second) = (ask(), ask())
        let stage = try #require(await first.value)
        #expect(await second.value === stage)
        #expect(loader.stage === stage)
    }

    @Test("a game nobody has is missing, one of this phone that is over is gone")
    func missing() async throws {
        let services = try await services()
        let loader = GameLoader(ref: "device-00000000", services: services)
        await loader.load()
        guard case .gone = loader.phase else { return #expect(Bool(false), "\(loader.phase)") }
    }

    @Test("a game against the computer: resign, the server hears it, the card and its next steps")
    func computerGame() async throws {
        let stage = try await stage("cmf8klfshmvb3n26ffkbl678w", services(engine: ScriptedEngine(replies: ["e7e5"])))
        stage.appear { _ in }
        defer { stage.disappear() }
        #expect(stage.isBot && stage.isOnServer && !stage.canReload)
        #expect(stage.title == "vs Engine 1200 · unrated")
        stage.boardDid(move("e2e4"))
        #expect(await until { stage.plies == 2 })
        // The reply can come from the opening book.
        #expect(stage.sans.count == 2 && stage.sans.first == "e4")
        #expect(stage.myMoves == 1)

        stage.step(-1)
        #expect(stage.controller.game.view == 1)
        #expect(stage.canStepForward)
        stage.step(1)
        #expect(stage.controller.game.view == nil)
        #expect(!stage.canStepForward)

        stage.controller.resign()
        let view = stage.controller.view
        #expect(stage.result(view)?.title == "You resigned")
        #expect(stage.canHaveReview)
        #expect(await until { stage.completed != nil })
        #expect(!stage.isSavedOffline)
        guard case .play = stage.newGameRoute else { return #expect(Bool(false), "\(stage.newGameRoute)") }
    }

    @Test("a rematch of a computer game asks the server for a new game and opens it")
    func rematch() async throws {
        let stage = try await stage("cmf8klfshmvb3n26ffkbl678w", services())
        var opened: String?
        stage.appear { opened = $0 }
        defer { stage.disappear() }
        stage.controller.resign()
        await stage.playAgain(.rematch) { _ in }
        #expect(opened != nil)
        #expect(stage.device?.createError == nil)
    }

    @Test("a legend's game: names, study, the reveal and the comparison")
    func legend() async throws {
        let stage = try await stage("cmhhzd6ogh2vyuyd4dyi8mrq9", services(engine: ScriptedEngine(replies: ["c6b5"])))
        stage.appear { _ in }
        defer { stage.disappear() }
        #expect(stage.playsAs == PlaysAs(try #require(stage.legend), side: .white))
        #expect(stage.playsAs?.me == "Morphy")
        #expect(stage.state.phase == .study)
        #expect(stage.controller.view.board.input == .none)
        stage.boardDid(move("c3b5"))
        #expect(stage.plies == 0)
        stage.controller.ready()
        #expect(stage.state.phase == .playing)
        #expect(stage.device?.bot.allowsAssists == false)
        stage.boardDid(move("c3b5"))
        #expect(await until { stage.plies == 2 })
        stage.controller.resign()
        #expect(await until { stage.reveal != nil })
        #expect(stage.reveal?.foundLegendMove == true)
        #expect(stage.comparison != nil)
    }

    @Test("a person without membership plays on this phone: nothing is saved, no review")
    func onThisPhone() async throws {
        let services = try await services("non-member", engine: ScriptedEngine(replies: ["e7e5"]))
        let games = try #require(BotGames.of(services))
        let ref = games.create(startFEN: FEN.initial, human: .white, botElo: 800, clock: nil)
        let stage = try await stage(ref, services)
        stage.appear { _ in }
        defer { stage.disappear() }
        #expect(!stage.isOnServer && !stage.canHaveReview)
        stage.boardDid(move("e2e4"))
        #expect(await until { stage.plies == 2 })
        stage.controller.resign()
        #expect(!stage.isSavedOffline)
        #expect(stage.overModel.primary == nil || !stage.canHaveReview)
        var opened: String?
        stage.open = { opened = $0 }
        await stage.playAgain(.rematch) { _ in }
        #expect(opened.map(BotGames.isOnDeviceOnly) == true)
        #expect(opened != ref)
    }

    @Test("a finished game that is opened again")
    func finished() async throws {
        let stage = try await stage("cmsqtlqeieei16pu8kvr3jkcd", services())
        stage.appear { _ in }
        defer { stage.disappear() }
        let view = stage.controller.view
        #expect(view.zone == .ended)
        #expect(GameCopy.endedLine(view.result, stage.seats) == "knightowl_88 won by checkmate on move 66.")
        #expect(!stage.wasEndedRecently)
    }

    @Test("a live game: colours, title, what the bars and the leaving question say")
    func live() async throws {
        let stage = try await stage("cmtbait8rmurmdru1jnnrkb5e", services())
        #expect(!stage.isBot)
        #expect(stage.mySide == .black)
        #expect(stage.title == "Rapid 10+5 · rated")
        #expect(stage.seats.opponent == "vera_b")
        #expect(GameCopy.leaveMessage(stage.state).contains("30 seconds"))
        let view = stage.controller.view
        #expect(stage.orientation(view, whiteBelow: false) == .black)
        stage.isFlipped = true
        #expect(stage.orientation(view, whiteBelow: false) == .white)
        #expect(stage.pgn?.contains("[Black \"knightowl_88\"]") == true)
    }

    @Test("a watched game belongs to nobody here")
    func watched() async throws {
        let stage = try await stage("cmp2srxthibc4wswkm7bdxtpv", services())
        #expect(stage.mySide == nil)
        #expect(!stage.canHaveReview)
        #expect(stage.seats.isSpectator)
        #expect(stage.title == "Watching · Rapid 10+5")
    }
}

@MainActor
@Suite("The stage's places")
struct StageLayoutTests {
    @Test("phones stack, wide screens stand side by side")
    func layouts() {
        let phone = StageLayout(CGSize(width: 402, height: 737))
        #expect(!phone.isSide && !phone.isCompact)
        #expect(phone.boardSide(zone: 0) == 402)
        #expect(phone.boardSide(zone: StageLayout.card) < 402)
        let small = StageLayout(CGSize(width: 375, height: 603))
        #expect(small.isCompact)
        let tablet = StageLayout(CGSize(width: 1180, height: 750))
        #expect(tablet.isSide)
        #expect(1180 - tablet.boardSide(zone: 0) >= StageLayout.minPanel)
    }
}
