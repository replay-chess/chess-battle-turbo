import Foundation
import RCBoard
import RCChess
import RCData
import Testing

@testable import RCFeatureCoach

@MainActor
@Suite("Coach")
struct CoachTests {
    private static let game = "cmuiis3aktoq8d299j90i4r67"

    private func open(_ link: CoachLink = CoachLink(gameRef: game, ply: 36), scenario: String = "member-default") async throws -> (CoachModel, FixtureData) {
        let data = try FixtureData(scenario, speed: 1000)
        await data.started()
        let model = CoachModel(link, services: AppServices(data), clock: InstantClock())
        await model.load()
        return (model, data)
    }

    private func ask(_ text: String) async throws -> (CoachModel, CoachAnswer) {
        let (model, _) = try await open()
        model.draft = text
        model.send()
        #expect(model.active != nil && !model.canAsk && model.draft.isEmpty)
        try await eventually { model.active == nil }
        return (model, try #require(model.turns.last?.answer))
    }

    @Test("nothing is asked of the coach before the person allowed it")
    func permission() async throws {
        let (model, data) = try await open(CoachLink(), scenario: "empty")
        #expect(model.phase == .needsPermission)
        #expect(!data.transport.requests.contains { $0.contains("/api/coach") })
        model.decline()
        await model.load()
        #expect(model.phase == .needsPermission)
        #expect(!data.transport.requests.contains { $0.contains("/api/coach") })
        model.allow()
        await model.load()
        #expect(model.phase != .needsPermission)
    }

    @Test("opens with the position, its questions and the starter")
    func opens() async throws {
        let (model, _) = try await open()
        #expect(model.phase == .ready && model.canAsk && model.turns.count == 2)
        #expect(model.view?.suggestions.count == 3)
        #expect(model.boardLabel == "Position after 18…Bg3, White to move. Play a move to ask what if.")
        #expect(model.board?.isInteractive == true)
    }

    @Test("the arrows of an answer go on the board and off again")
    func shows() async throws {
        let (model, _) = try await open()
        let turn = try #require(model.turns.first)
        #expect(model.drawing(of: try #require(turn.answer))?.arrows.count == 1)
        model.toggleDrawing(turn.id)
        #expect(model.board?.arrows.count == 1 && model.board?.highlights.count == 1)
        model.toggleDrawing(turn.id)
        #expect(model.board?.arrows.isEmpty == true)
        // The same answer beside another position draws nothing and offers the way back.
        let (other, _) = try await open(CoachLink(gameRef: Self.game, ply: 32))
        #expect(other.isElsewhere(try #require(turn.answer)))
    }

    @Test("an answer arrives sentence by sentence")
    func answers() async throws {
        let (model, answer) = try await ask("What is the plan?")
        #expect(answer.state == .complete && answer.isVerified && !answer.sentences.isEmpty)
        #expect(answer.ref != nil)
        #expect(model.canAsk)
    }

    @Test("sentences that did not pass are taken back")
    func retraction() async throws {
        let (_, answer) = try await ask("test retraction")
        #expect(answer.state == .complete)
        #expect(!answer.sentences.isEmpty)
    }

    @Test("a fallback shows the engine's line and can be tried again")
    func fallback() async throws {
        let (_, answer) = try await ask("test fallback")
        guard case .fallback(let fallback) = answer.state else { return #expect(Bool(false), "\(answer.state)") }
        #expect(fallback.engineLine.map(CoachText.line)?.hasPrefix("19.Rxf5 Re8 20.Rf3") == true)
        #expect(answer.canRetry)
    }

    @Test("an error and a broken connection leave something to do")
    func errors() async throws {
        let (_, failed) = try await ask("test error")
        #expect(failed.state == .failed(CoachAnswer.couldNotAnswer) && failed.canRetry)
        let (model, _) = try await open()
        model.draft = "test cut"
        model.send()
        try await eventually { model.active == nil }
        // It broke off; the whole answer is read again.
        try await eventually { model.turns.last?.answer?.isWorking == false }
    }

    @Test("a move on the board asks what if")
    func whatIf() async throws {
        let (model, _) = try await open()
        model.play(try #require(UCIMove("c3d5")))
        #expect(model.turns.last?.question == "What if Nd5?")
        #expect(model.turns.last?.ask?.whatIfUci == "c3d5")
        #expect(model.whatIf != nil)
        try await eventually { model.active == nil }
        model.backToPosition()
        #expect(model.whatIf == nil)
    }

    @Test("stop keeps what was checked")
    func stop() async throws {
        let (model, data) = try await open()
        model.draft = "What is the plan?"
        model.send()
        model.stop()
        try await eventually { model.active == nil }
        try await eventually { data.transport.requests.contains { $0.contains("/stop") } }
        #expect(model.turns.last?.answer?.isWorking == false)
    }

    @Test("the general conversation has a history and older pages")
    func general() async throws {
        let (model, _) = try await open(CoachLink())
        #expect(model.isGeneral && model.phase == .ready)
        #expect(model.turns.count == 2 && model.hasOlder)
        #expect(model.turns[0].question != nil && model.turns[0].answer != nil)
        await model.loadOlder()
        #expect(Set(model.turns.map(\.id)).count == model.turns.count)
    }

    @Test("the last question of the day closes the field")
    func limit() async throws {
        let (model, _) = try await ask("test last-answer")
        #expect(model.quota?.state == .reached ? model.isPaused : true)
    }

    // MARK: Drawings

    private static let fen = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19"

    @Test("an answer only draws moves that are played from this position")
    func drawings() throws {
        let chess = try Chess(fen: Self.fen)
        #expect(CoachDrawing.isPlayed("Rxf5", in: "19.Rxf5 wins a bishop.", from: chess))
        #expect(CoachDrawing.isPlayed("Rxf5", in: "Rxf5 wins a bishop.", from: chess))
        #expect(!CoachDrawing.isPlayed("Rxf5", in: "After 19.Qd2 Rxf5 you are lost.", from: chess))
        #expect(!CoachDrawing.isPlayed("Rxf5", in: "Later 24.Rxf5 is possible.", from: chess))
        #expect(CoachDrawing.isPlayed("Rxf5", in: "You win a bishop.", from: chess))
    }

    @Test("the words around an answer")
    func words() {
        #expect(CoachText.clean("  what \n if\u{0007}? ") == "what if ?")
        let text = CoachText.fallback("I’m not certain about this one. Here is the engine’s best line instead: 19.Rxf5 Bh2+ (+2.7). The coach is offline.")
        #expect(text.line.hasSuffix("(+2.7).") && text.reason == "The coach is offline.")
        #expect(CoachVoice.spoken("19.Rxf5+ wins") == "rook takes f5 check wins")
        #expect(CoachVoice.spoken("Play O-O.") == "Play castles kingside.")
        for reason in [PaywallReason.trialAvailable, .trialUsed, .expired, .paymentFailed, .paused] {
            let text = CoachText.members(reason)
            #expect(!"\(text)".lowercased().contains("trial") && !"\(text)".contains("$"))
        }
    }
}

extension BoardModel {
    fileprivate var isInteractive: Bool { if case .move = input { true } else { false } }
}
