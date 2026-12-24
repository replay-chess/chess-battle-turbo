import RCTestSupport
import Testing

@testable import RCChess

/// packages/game-core/test/end.test.ts
@Suite struct BoardEndTests {
    typealias End = ChessRules.BoardEnd

    @Test func checkmateWinsForTheMover() throws {
        #expect(ChessRules.boardEnd(try game(FEN.initial, "f3 e5 g4 Qh4#")) == End(.checkmate, winner: .black))
    }

    @Test func checkmateBeatsFiftyMovesAndStalemateBeatsInsufficientMaterial() throws {
        let mate = try game("7k/8/6K1/8/8/8/8/R7 w - - 99 120", "Ra8#")
        #expect(mate.isFiftyMoves)
        #expect(ChessRules.boardEnd(mate) == End(.checkmate, winner: .white))
        let stale = try Chess(fen: "k7/2K5/2N5/8/8/8/8/8 b - - 0 1")
        #expect(stale.isStalemate && stale.isInsufficientMaterial)
        #expect(ChessRules.boardEnd(stale) == End(.stalemate))
    }

    @Test func insufficientMaterialBeatsFiftyMoves() throws {
        let chess = try Chess(fen: "8/8/4k3/8/8/4K3/8/8 w - - 100 80")
        #expect(chess.isFiftyMoves)
        #expect(ChessRules.boardEnd(chess) == End(.insufficientMaterial))
    }

    @Test func threefoldByTransposition() throws {
        var chess = try game(FEN.initial, "Nf3 Nf6 Nc3 Nc6 Nb1 Nb8 Ng1 Ng8 Nc3 Nc6 Nf3 Nf6 Ng1 Ng8 Nb1")
        #expect(ChessRules.boardEnd(chess) == nil)
        chess.play(san: "Nb8")
        #expect(ChessRules.boardEnd(chess) == End(.threefold))
    }

    @Test func threefoldNeedsTheHistory() throws {
        let moves = try uciLine(FEN.initial, "Nf3 Nf6 Ng1 Ng8 Nf3 Nf6 Ng1 Ng8")
        let chess = try ChessRules.replay(startFEN: FEN.initial, moves: moves).chess
        #expect(ChessRules.boardEnd(chess)?.method == .threefold)
        #expect(ChessRules.boardEnd(try Chess(fen: chess.fen)) == nil)
    }

    @Test func fiftyMovesAtExactlyAHundred() throws {
        var chess = try Chess(fen: "8/8/4k3/8/8/4K3/8/R6r w - - 98 120")
        chess.play(san: "Ra7")
        #expect(ChessRules.boardEnd(chess) == nil)
        chess.play(san: "Rh2")
        #expect(ChessRules.boardEnd(chess) == End(.fiftyMove))
    }

    @Test(arguments: [
        ("8/8/4k3/8/8/4K3/8/8 w - - 0 1", true),
        ("8/8/4k3/8/8/4K3/8/5B2 w - - 0 1", true),
        ("8/8/4k3/8/8/4K3/8/5N2 w - - 0 1", true),
        ("8/8/2b1k3/8/8/4K3/8/5B2 w - - 0 1", true),
        ("8/8/3bk3/8/8/4K3/8/5B2 w - - 0 1", false),
        ("8/8/4k3/8/8/4K3/8/4NN2 w - - 0 1", false),
        ("8/8/4k3/8/8/4K3/4P3/8 w - - 0 1", false),
    ]) func insufficientMaterial(fen: String, insufficient: Bool) throws {
        #expect((ChessRules.boardEnd(try Chess(fen: fen))?.method == .insufficientMaterial) == insufficient)
    }
}

/// packages/game-core/test/insufficient.test.ts
@Suite struct TimeoutTests {
    /// White runs out of time; only Black's material counts.
    func end(black: String) -> ChessRules.BoardEnd {
        ChessRules.timeoutEnd("\(black)/8/8/8/8/8/8/4K2Q w - - 0 60", flagged: .white)
    }

    @Test(arguments: ["4k3", "3nk3", "3bk3"]) func drawWhenTheOtherSideCannotMate(black: String) {
        #expect(end(black: black) == .init(.timeoutVsInsufficient))
    }

    @Test(arguments: ["2nnk3", "3pk3", "3rk3", "2bbk3"]) func lossOtherwise(black: String) {
        #expect(end(black: black) == .init(.timeout, winner: .black))
    }

    @Test func ownMaterialDoesNotMatter() {
        #expect(!ChessRules.canWinOnTime("4k3/8/8/8/8/8/8/4K3 w - - 0 1", side: .black))
        #expect(
            ChessRules.timeoutEnd("4k3/8/8/8/8/8/8/Q3K3 w - - 0 1", flagged: .white) == .init(.timeoutVsInsufficient))
    }
}

@Suite struct ChessTests {
    static let kiwipete = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"

    @Test func shortFENsAreCompletedAsChessJsDoes() throws {
        #expect(try Chess(fen: "4k3/8/8/8/8/8/8/4K3 w").fen == "4k3/8/8/8/8/8/8/4K3 w - - 0 1")
        #expect(try Chess(fen: "4k3/8/8/8/8/8/8/4K3 b - - 7").fen == "4k3/8/8/8/8/8/8/4K3 b - - 7 1")
        #expect(throws: FENError.self) { try Chess(fen: "4k3/8/8/8/8/8/8/4K3") }
        #expect(!FEN.isValid("4k3/8/8/8/8/8/8/4K3 w"), "a stored FEN must be complete")
    }

    /// The looser forms chess.js accepts from people and old files.
    @Test(
        arguments: [
            ("e4", "e4"), ("e2e4", "e4"), ("e2-e4", "e4"), ("Pe2-e4", "e4"), ("Ng1f3", "Nf3"), ("Ng1-f3", "Nf3"),
            ("Ngf3", "Nf3"), ("N1f3", "Nf3"), ("Nf3!?", "Nf3"), ("Nf3+", "Nf3"), ("Nf6", nil), ("e5", nil), ("", nil),
            ("O-O", nil), ("hello", nil), ("--", nil),
        ] as [(String, String?)]) func looseSAN(text: String, expected: String?)
    {
        #expect(move(text, in: Chess())?.san == expected)
    }

    @Test func looseCapturesCastlingAndPromotions() throws {
        let castles = try Chess(fen: Self.kiwipete)
        #expect(move("0-0", in: castles)?.castling == .kingside)
        #expect(move("0-0-0", in: castles)?.san == "O-O-O")
        #expect(move("Nd7", in: castles)?.san == "Nxd7", "a missing x")
        let promotes = try Chess(fen: "n1n5/1P1k4/8/8/8/8/4K3/8 w - - 0 1")
        for (text, san) in [
            ("bxa8=Q", "bxa8=Q"), ("bxa8Q", "bxa8=Q"), ("b7a8q", "bxa8=Q"), ("b7xc8R", "bxc8=R"), ("b8=N+", "b8=N+"),
        ] {
            #expect(move(text, in: promotes)?.san == san, "\(text)")
        }
    }

    @Test func attackersPiecesAndRights() throws {
        let chess = try Chess(fen: Self.kiwipete)
        #expect(chess.attackers(of: sq("e6"), by: .black).map(\.name) == ["d7", "e7", "f7"])
        #expect(chess.attackers(of: sq("d5"), by: .white).map(\.name) == ["e4", "c3"])
        #expect(chess.isAttacked(sq("d3"), by: .black) && !chess.isAttacked(sq("a1"), by: .black))
        #expect(chess[sq("e5")] == Piece(.white, .knight) && chess[sq("e3")] == nil)
        #expect(chess.pieces == FEN.pieces(chess.fen) && chess.pieces.count == 32)
        #expect(chess.king(.black) == sq("e8"))
        #expect(chess.castlingRights(.white) == (true, true))
        #expect(chess.destinations(from: sq("e1")).map(\.name) == ["f1", "d1", "g1", "c1"])
        #expect(chess.destinations(from: sq("e8")).isEmpty, "not Black's turn")
    }

    @Test func mateInOne() throws {
        #expect(try game(FEN.initial, "f3 e5 g4").hasMateInOne)
        #expect(!Chess().hasMateInOne)
    }

    /// Rights that do not fit the position are kept as given, as chess.js does; nothing may read outside the board.
    @Test(arguments: ["7K", "K7", "6K1", "1K6", "2K5"]) func strayCastlingRights(row: String) throws {
        var chess = try Chess(fen: "4k3/8/8/8/8/8/8/\(row) w KQ - 0 1")
        for move in chess.legalMoves {
            let before = chess.fen
            chess.play(uci: move.uci)
            chess.undo()
            #expect(chess.fen == before)
        }
    }

    @Test func promotionSquares() {
        let fen = "4k3/1P6/8/8/8/8/6p1/4K3 w - - 0 1"
        #expect(ChessRules.isPromotion(fen, from: sq("b7"), to: sq("b8")))
        #expect(ChessRules.isPromotion(fen, from: sq("g2"), to: sq("g1")))
        #expect(!ChessRules.isPromotion(fen, from: sq("e1"), to: sq("e2")))
        #expect(!ChessRules.isPromotion(fen, from: sq("a7"), to: sq("a8")))
    }

    @Test func squaresAndMoves() throws {
        #expect(Square.all.map(\.name).prefix(3) == ["a8", "b8", "c8"] && sq("h1").index == 63)
        #expect(sq("a1").file == 0 && sq("a1").rank == 0 && sq("h8").rank == 7 && sq("c4").fileLetter == "c")
        #expect(!sq("a1").isLight && sq("h1").isLight)
        for bad in ["", "e", "e9", "i4", "E4", "e44"] { #expect(Square(bad) == nil) }
        #expect(UCIMove("e7e8q") == UCIMove(from: sq("e7"), to: sq("e8"), promotion: .queen))
        #expect(UCIMove("e7e8q")?.uci == "e7e8q")
        for bad in ["e2e", "e2e4k", "e2e4p", "E2E4", "e2e4 "] { #expect(UCIMove(bad) == nil) }
        #expect(ChessRules.splitMoves(" e2e4  e7e5 ") == ["e2e4", "e7e5"] && ChessRules.splitMoves("").isEmpty)
        #expect(throws: ChessRules.ReplayError.illegalMove(index: 1, uci: "e2e4")) {
            try ChessRules.replay(startFEN: FEN.initial, moves: ["e2e4", "e2e4"])
        }
        #expect(ChessRules.material("4k3/8/8/8/8/8/8/R3K1N1 w - - 0 1").label(for: .white) == "+8 material")
        #expect(ChessRules.material("4k3/8/8/8/8/8/8/R3K1N1 w - - 0 1").label(for: .black) == "")
    }
}
