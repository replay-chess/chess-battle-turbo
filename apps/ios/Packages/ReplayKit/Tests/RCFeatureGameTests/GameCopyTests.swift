import RCBoard
import RCChess
import RCData
import RCRealtime
import Testing

@testable import RCFeatureGame

@Suite("Words of the game screen")
struct GameCopyTests {
    private let seats = Seats(liveState())

    private func result(_ method: EndMethod?, winner: Side?, abortedBy: AbortedBy? = nil, me: Side? = .white, mode: LiveGameMode = .online) -> GameCopy.Result {
        let state = liveState(["e2e4", "e7e5", "g1f3"], phase: .ended, me: me) {
            $0.mode = mode
            $0.result = GameResult(winner: winner, method: method, ply: 3, endedAt: 1_000_000, abortedBy: abortedBy)
        }
        let view = clientGame(state).viewState(serverNow: 1_000_000)
        return GameCopy.result(view.result!, Seats(state), state, lastMove: "2.Nf3")
    }

    @Test("every message has words", arguments: GameToastCode.allCases)
    func messages(_ code: GameToastCode) {
        let toast = GameToast(code, at: 0, .init(text: "Hint 1 of 2", uci: "e2e4", canOfferAtPly: 4))
        let text = GameCopy.message(toast, seats, liveState())
        #expect(text?.isEmpty == false)
        #expect(text?.contains("Optional") == false)
    }

    @Test("a premove is named by its piece and square")
    func premoves() {
        #expect(GameCopy.premove("e2e4", fen: FEN.initial) == "e4")
        #expect(GameCopy.premove("g1f3", fen: FEN.initial) == "Nf3")
        #expect(GameCopy.premove("d1d7", fen: FEN.initial) == "Qxd7")
        #expect(GameCopy.premove("e2d7", fen: FEN.initial) == "exd7")
        #expect(GameCopy.premove("e1g1", fen: FEN.initial) == "O-O")
        #expect(GameCopy.premove("e1c1", fen: FEN.initial) == "O-O-O")
    }

    @Test("the moves until the next draw offer")
    func drawWait() {
        #expect(GameCopy.movesUntil(14, now: 10) == 2)
        #expect(GameCopy.movesUntil(11, now: 10) == 1)
        #expect(GameCopy.movesUntil(0, now: 10) == 1)
        let toast = GameToast(.drawDeclined, at: 0, .init(canOfferAtPly: 4))
        #expect(GameCopy.message(toast, seats, liveState()) == "vera_b declined the draw. You can offer again in 2 moves.")
    }

    @Test("results of a player")
    func results() {
        #expect(result(.checkmate, winner: .white).title == "You won by checkmate")
        #expect(result(.checkmate, winner: .white).outcome == .victory)
        #expect(result(.checkmate, winner: .black).title == "vera_b won by checkmate")
        #expect(result(.checkmate, winner: .black).method == "Checkmate · move 2")
        #expect(result(.resignation, winner: .white).title == "vera_b resigned")
        #expect(result(.timeout, winner: .black).method == "Your clock ran out · move 2")
        #expect(result(.agreement, winner: nil).outcome == .draw)
        #expect(result(.abandoned, winner: .white).title == "You won · vera_b left the game")
        #expect(result(.aborted, winner: nil, abortedBy: .noShow).method == "Opponent didn’t join · not rated")
        #expect(result(.aborted, winner: nil, abortedBy: .white).method == "You aborted the game · not rated")
        #expect(result(.aborted, winner: nil, abortedBy: .stale, mode: .friend).title == "Challenge cancelled")
        #expect(result(nil, winner: .white).title == "You won")
    }

    @Test("results of a spectator name the colours")
    func watched() {
        let r = result(.checkmate, winner: .white, me: nil)
        #expect(r.outcome == .watched)
        #expect(r.title == "White wins by checkmate")
        #expect(r.method == "knightowl_88 vs vera_b · 2.Nf3")
        #expect(result(.abandoned, winner: .black, me: nil).title == "Black wins · knightowl_88 left")
    }

    @Test("every way to end has words", arguments: EndMethod.allCases)
    func methods(_ method: EndMethod) {
        for winner in [Side.white, .black, nil] {
            let r = result(method, winner: winner)
            #expect(!r.title.isEmpty && !r.method.isEmpty)
        }
    }

    @Test("rating line")
    func ratings() {
        #expect(GameCopy.ratingLine(pool: "blitz", before: 1184, after: 1192, delta: 8, isProvisional: false) == "Blitz 1184 → 1192 (+8)")
        #expect(GameCopy.ratingLine(pool: "blitz", before: 1184, after: 1176, delta: -8, isProvisional: true) == "Blitz 1184 → 1176? (−8)")
    }

    @Test("resigning says what it costs")
    func resign() {
        var state = liveState()
        state.stakes = GameStakes(win: 8, draw: 0, loss: -7)
        #expect(GameCopy.resignMessage(seats, state) == "vera_b wins and you lose about 7 rating points. The coach will still review it.")
        state.stakes = nil
        state.rated = false
        #expect(GameCopy.resignMessage(seats, state) == "This game isn’t rated. The coach will still review it.")
        state.mode = .bot
        #expect(GameCopy.resignMessage(Seats(state), state) == "The engine wins.")
    }

    @Test("moves for VoiceOver")
    func speech() {
        #expect(GameSpeech.san("Nf3") == "knight f3")
        #expect(GameSpeech.san("Nbxd7+") == "knight b takes d7, check")
        #expect(GameSpeech.san("exd8=Q#") == "e takes d8, promotes to queen, checkmate")
        #expect(GameSpeech.san("O-O-O") == "castles queenside")
        #expect(GameSpeech.move("e4", by: .white, seats) == "You: e4.")
        #expect(GameSpeech.move("e5", by: .black, seats) == "vera_b: e5.")
    }

    @Test("arena lines")
    func arena() {
        #expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 103].map(ArenaCopy.ordinal) == ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "103rd"])
        #expect(ArenaCopy.left(1_122_000) == "18:42")
        #expect(ArenaCopy.left(3_725_000) == "1:02:05")
        let t = GameTournament(slug: "a", name: "A", endsAt: 2_122_000, arenaClosed: false, place: 3, of: 41, points: 14, fire: false)
        #expect(ArenaCopy.strip(t, now: 1_000_000) == "18:42 left · you’re 3rd · 14 pts")
        #expect(ArenaCopy.strip(t, now: 3_000_000) == "Arena closed · this game still counts")
    }

    @Test("what the review has to say")
    func overModel() {
        #expect(GameOverModel(nil, plies: 4, isFresh: true).primary == nil)
        #expect(GameOverModel(nil, plies: 20, isFresh: true).primary == .analysing(percent: 0))
        #expect(GameOverModel(nil, plies: 20, isFresh: false).primary == .open)
        var facts = ReviewFacts(.running)
        facts.gradedPlies = 23
        facts.totalPlies = 61
        let running = GameOverModel(facts, plies: 61, isFresh: true)
        #expect(running.primary == .analysing(percent: 37))
        #expect(running.accuracy == .analysing("Analysing · move 12 of 31", share: 0.37))
        #expect(GameOverModel(ReviewFacts(.skipped), plies: 20, isFresh: true).primary == nil)
        #expect(GameOverModel(ReviewFacts(.failed), plies: 20, isFresh: true).accuracy == .paused("Review paused"))
        #expect(GameOverModel.queued(40) == "Waiting for the engine · about 40 s")
        #expect(GameOverModel.queued(150) == "Waiting for the engine · about 3 min")
    }
}
