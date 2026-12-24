import RCChess
import RCData
import RCRealtime
import Testing

@testable import RCFeatureGame

@Suite("Sounds, haptics and spoken words")
struct GameFeedbackTests {
    private func feedback(_ old: GameState, _ new: GameState) -> GameFeedback {
        let ended = new.phase == .ended ? GameCopy.Result(outcome: .victory, title: "You won by checkmate", method: "Checkmate · move 4") : nil
        return GameFeedback(from: clientGame(old), to: clientGame(new), seats: Seats(new), ended: ended)
    }

    @Test("the own move is loud, the opponent's softer")
    func gains() {
        let mine = feedback(liveState(), liveState(["e2e4"]))
        #expect(mine.sounds == [.init(cue: .move)])
        #expect(mine.haptics == [.moveLanded])
        #expect(mine.spoken == ["You: e4."])
        let theirs = feedback(liveState(["e2e4"]), liveState(["e2e4", "e7e5"]))
        #expect(theirs.sounds == [.init(cue: .move, gain: 0.7)])
    }

    @Test("check, castling, capture and promotion have their own sound")
    func cues() throws {
        let scandinavian = ["e2e4", "d7d5"]
        #expect(feedback(liveState(scandinavian), liveState(scandinavian + ["e4d5"])).sounds.first?.cue == .capture)
        let check = feedback(liveState(["e2e4", "f7f5"]), liveState(["e2e4", "f7f5", "d1h5"]))
        #expect(check.sounds.first?.cue == .check)
        #expect(!check.isUrgent)
        let opening = ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "g8f6"]
        #expect(feedback(liveState(opening), liveState(opening + ["e1g1"])).sounds.first?.cue == .castle)
    }

    @Test("a check against us interrupts VoiceOver")
    func urgent() {
        let moves = ["e2e4", "e7e5", "f2f4"]
        let f = feedback(liveState(moves), liveState(moves + ["d8h4"]))
        #expect(f.isUrgent)
        #expect(f.haptics == [.check])
    }

    @Test("a snapshot after a long gap is silent")
    func snapshots() {
        #expect(feedback(liveState(), liveState(["e2e4", "e7e5", "g1f3"])).sounds.isEmpty)
    }

    @Test("the end is the only sound of its change")
    func end() {
        let mate = ["e2e4", "e7e5", "f1c4", "b8c6", "d1h5", "g8f6"]
        let over = liveState(mate + ["h5f7"], phase: .ended)
        let f = feedback(liveState(mate), over)
        #expect(f.sounds == [.init(cue: .gameEnd)])
        #expect(f.haptics == [.gameWon])
        #expect(f.spoken.last == "Game over. Victory. You won by checkmate. Checkmate · move 4.")
    }

    @Test("offers and a lost opponent call for attention")
    func notices() {
        let offer = feedback(liveState(["e2e4"]), liveState(["e2e4"]) { $0.drawOffer = .init(by: .black, ply: 1) })
        #expect(offer.sounds == [.init(cue: .notify)])
        #expect(offer.spoken == ["vera_b offers a draw."])
        let own = feedback(liveState(["e2e4"]), liveState(["e2e4"]) { $0.drawOffer = .init(by: .white, ply: 1) })
        #expect(own.sounds.isEmpty)
        let gone = feedback(liveState(["e2e4"]), liveState(["e2e4"]) { $0.players.b.online = false })
        #expect(gone.spoken == ["vera_b disconnected."])
    }

    @Test("the game begins with a sound, spectators hear only the end")
    func startAndSpectators() {
        #expect(feedback(liveState(phase: .study), liveState(phase: .firstMove)).sounds == [.init(cue: .gameStart)])
        #expect(feedback(liveState(me: nil), liveState(["e2e4"], me: nil)).sounds.isEmpty)
        #expect(feedback(liveState(me: nil), liveState(["e2e4"], me: nil)).spoken == ["knightowl_88: e4."])
    }
}
