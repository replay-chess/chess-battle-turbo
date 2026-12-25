import Foundation
import RCChess
import RCData
import RCRealtime
import Testing

@testable import RCFeatureGame

@MainActor
@Suite("Games against the engine")
struct DeviceGameTests {
    private func games(_ engine: ScriptedEngine = ScriptedEngine(), folder: URL = temporaryFolder()) -> BotGames {
        BotGames(api: UnavailableAPIClient(), engine: engine, folder: folder)
    }

    private func controller(_ games: BotGames, _ ref: String) throws -> DeviceGameController {
        let game = try #require(games.deviceGame(ref))
        return try #require(DeviceGameController(GameState(device: game, me: nil), snapshot: game, services: games.services))
    }

    /// The screen asks for the game each time it draws, and draws again when the game is another one: a value that changes
    /// with the time alone would draw for ever.
    @Test("the passing time alone does not change the game", arguments: [Side.white, .black])
    func standsStill(_ me: Side) async throws {
        let games = games(ScriptedEngine(replies: ["e2e4", "e7e5"]))
        let ref = games.create(startFEN: FEN.initial, human: me, botElo: 2200, clock: ClockSetting(initialSeconds: 300, incrementSeconds: 3))
        let c = try controller(games, ref)
        func check(_ moment: String) async throws {
            let (before, view) = (c.game, c.view)
            try await Task.sleep(for: .milliseconds(30))
            #expect(c.game == before, "\(moment)")
            #expect(c.view == view, "\(moment)")
        }
        try await check("not begun")
        c.start()
        try await check("begun")
        c.setHidden(true)
        try await check("hidden before the first move")
        c.setHidden(false)
        #expect(await until { c.game.state.turn == me })
        try await check("my turn")
        c.move(me == .white ? "e2e4" : "e7e5")
        #expect(await until { c.game.state.moveList.count >= 2 })
        try await check("clocks run")
        c.setHidden(true)
        try await check("hidden")
        c.setHidden(false)
        try await check("back")
        c.resign()
        try await check("over")
    }

    @Test("a game that is only on this phone: play, take back, hint, resign")
    func wholeGame() async throws {
        let games = games(ScriptedEngine(replies: ["e7e5", "e7e5"]))
        let ref = games.create(startFEN: FEN.initial, human: .white, botElo: 2200, clock: ClockSetting(initialSeconds: 300, incrementSeconds: 3))
        #expect(BotGames.isOnDeviceOnly(ref))
        let c = try controller(games, ref)
        #expect(c.game.state.header.right == "vs Engine 2200 · unrated")
        c.start()
        #expect(c.view.primary == .bot)
        #expect(c.game.bot?.clocksPending == true)
        #expect(c.view.board.input == .move)

        c.move("e2e4")
        #expect(c.game.state.moves == "e2e4")
        #expect(await until { c.game.state.moveList.count == 2 })
        #expect(c.game.state.moves == "e2e4 e7e5")
        #expect(c.game.state.clocks.run == .white)

        c.bot.undo()
        #expect(c.game.state.moves.isEmpty)
        #expect(c.game.toast?.code == .tookBack)

        c.move("e2e4")
        #expect(await until { c.game.state.moveList.count == 2 })
        c.bot.showHint()
        #expect(await until { c.game.bot?.hint != nil })
        #expect(c.game.bot?.hint?.level == 1)

        c.act(.view(ply: 0))
        #expect(c.view.zone == .viewing)
        c.act(.view(ply: nil))

        c.move("g1f4")
        #expect(c.game.toast?.code == .illegal)

        c.act(.resignSheet(open: true))
        c.resign()
        #expect(c.view.zone == .result)
        #expect(c.view.result?.method == .resignation)
        #expect(c.view.result?.kind == .loss)
        #expect(!c.game.resignOpen)
        #expect(c.endedHere)
        #expect(games.deviceGame(ref) == nil)
    }

    @Test("the game goes on where it was after the app was killed")
    func resume() async throws {
        let folder = temporaryFolder()
        let first = games(ScriptedEngine(replies: ["c7c5"]), folder: folder)
        let ref = first.create(startFEN: FEN.initial, human: .white, botElo: 2200, clock: nil)
        let c = try controller(first, ref)
        c.start()
        c.move("e2e4")
        #expect(await until { c.game.state.moveList.count == 2 })
        // No `stop()`: the app is gone.
        let second = games(folder: folder)
        #expect(second.outbox.unfinishedDeviceGames.map(\.ref) == [ref])
        let again = try controller(second, ref)
        again.start()
        #expect(again.game.state.moves == "e2e4 c7c5")
        #expect(again.game.state.tc == nil)
        #expect(again.view.board.input == .move)
    }

    @Test("the engine moves first when the person has Black")
    func black() async throws {
        let games = games(ScriptedEngine(replies: ["d2d4"]))
        let ref = games.create(startFEN: FEN.initial, human: .black, botElo: 2200, clock: nil)
        let c = try controller(games, ref)
        #expect(c.view.board.orientation == .black)
        c.start()
        #expect(await until { c.game.state.moves == "d2d4" })
        #expect(c.view.board.input == .move)
    }

    @Test("a reply while an old move is on the board")
    func movedWhileViewing() async throws {
        let games = games(ScriptedEngine(replies: ["e7e5", "b8c6"]))
        let ref = games.create(startFEN: FEN.initial, human: .white, botElo: 2200, clock: nil)
        let c = try controller(games, ref)
        c.start()
        c.move("e2e4")
        #expect(await until { c.game.state.moveList.count == 2 })
        c.move("g1f3")
        c.act(.view(ply: 1))
        #expect(await until { c.game.state.moveList.count == 4 })
        #expect(c.game.view == 1)
        #expect(c.movedWhileViewing)
        c.act(.view(ply: nil))
        #expect(!c.movedWhileViewing)
    }

    @Test("a game of the server, as the fixtures have it")
    func serverGames() throws {
        let running = try fixture("cmf8klfshmvb3n26ffkbl678w")
        let game = try #require(BotGameSnapshot(running))
        #expect(game.human == .white)
        #expect(game.end == nil)
        #expect(game.clock == ClockSetting(initialSeconds: 300, incrementSeconds: 3))
        let over = try fixture("cm1e6x3849urjy8wo1l2qtji2")
        let ended = try #require(BotGameSnapshot(over))
        #expect(ended.end?.method == .resignation)
        let c = try #require(DeviceGameController(over.snapshot.state, snapshot: ended, services: games().services))
        #expect(c.view.zone == .ended)
        #expect(BotGameSnapshot(try fixture("cmtbait8rmurmdru1jnnrkb5e")) == nil)
    }

    @Test("the end goes to the server's shape unchanged")
    func completion() throws {
        var game = try #require(LocalGame(BotGameSnapshot(ref: "r", human: .white, clock: ClockSetting(initialSeconds: 60, incrementSeconds: 0)), at: 0))
        _ = game.play("e2e4", by: .white, at: 100)
        _ = game.play("e7e5", by: .black, at: 200)
        game.resign(at: 5_200)
        let wire = GameCompletion(try #require(game.completion))
        #expect(wire.result == .black)
        #expect(wire.method == .resignation)
        #expect(wire.moves == ["e2e4", "e7e5"])
        #expect(wire.finalClocksMs == BySide(w: 55_000, b: 60_000))
        #expect(GameCheckpoint(game.checkpoint).rev == 2)
    }
}
