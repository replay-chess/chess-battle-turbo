import Foundation

@testable import RCChess

/// The two finished games of packages/contracts/src/http/fixtures/review.ts (GAME and CLEAN) with their analysis.
/// Copied by a script; "running" is GAME with 20 graded plies.
struct ReviewFixture {
    var moves: String
    var sans: String
    var finalFEN: String
    var grades: GameGrades
    var whiteCounts: [Int]
    var blackCounts: [Int]

    var line: GameLine { GameLine(startFEN: FEN.initial, startPly: 0, moves: moves)! }

    static var running: ReviewFixture {
        var fixture = game
        let grades = game.grades
        fixture.grades = GameGrades(
            gradedPlies: 20, totalPlies: 54, evals: Array(grades.evals.prefix(21)),
            best: grades.best.split(separator: " ").prefix(20).joined(separator: " "),
            judgements: String(grades.judgements.prefix(20)))
        return fixture
    }

    static let game = ReviewFixture(
        moves: """
            e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 f3g5 d7d5 e4d5 c6a5 c4b5 c7c6 d5c6 b7c6 b5e2 h7h6 g5f3 e5e4 f3e5 f8d6 \
            d2d4 e4d3 e5d3 d8c7 h2h3 e8g8 e1g1 f8d8 b1c3 c8f5 c1e3 a5c4 b2b3 c4e3 f2e3 d6g3 d1d2 f5h7 e2f3 d8e8 \
            f3c6 c7c6 a1d1 c6b6 f1f6 b6f6 c3d5 f6d6 d3e1 g3e1 d2e1 a8d8 c2c4 g8h8
            """,
        sans: """
            e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Na5 Bb5+ c6 dxc6 bxc6 Be2 h6 Nf3 e4 Ne5 Bd6 d4 exd3 Nxd3 Qc7 h3 \
            O-O O-O Rd8 Nc3 Bf5 Be3 Nc4 b3 Nxe3 fxe3 Bg3 Qd2 Bh7 Bf3 Re8 Bxc6 Qxc6 Rad1 Qb6 Rxf6 Qxf6 Nd5 Qd6 \
            Ne1 Bxe1 Qxe1 Rad8 c4 Kh8
            """,
        finalFEN: "3rr2k/p4ppb/3q3p/3N4/2P5/1P2P2P/P5P1/3RQ1K1 w - - 1 28",
        grades: GameGrades(
            gradedPlies: 54, totalPlies: 54,
            evals: [
                30, 36, 36, 41, 31, 18, 18, -4, -5, -6, -8, -9, -3, -2, -2, -16, -12, -17, -20, -19, 20, 6, 4, 4, 7,
                -27, -16, -20, 5, -27, -10, -28, -27, -137, -140, -130, 290, -62, -69, -76, -66, -365, -388, -426,
                -371, -427, -428, -433, -427, -438, -425, -453, -420, -433, -402
            ],
            best: """
            e2e4 e7e5 g1f3 g8f6 d2d4 g8f6 d2d3 d7d5 e4d5 c6a5 c4b5 c7c6 d5c6 b7c6 b5d3 h7h6 g5h3 e5e4 f3e5 f8c5 \
            d2d4 e4d3 e5d3 e8g8 b2b3 e8g8 e1g1 c6c5 b1d2 a8b8 e2g4 a8b8 d1c1 c4e3 f2e3 f5h7 f1f5 f5h7 e2f3 c7e7 \
            c3e2 c7c6 f1f3 a8d8 d3f4 b6f6 c3d5 f6d6 d3f4 d6f8 d2e1 h7c2 e1f2 h7e4
            """,
            judgements: "kkkkkkkkkkkkkkkkkkkkkkkkgbbggEEEIbbXSbbEXbggIbbbEEbEEE"),
        whiteCounts: [0, 0, 0, 5, 3, 3, 12, 0, 0, 2, 0, 1, 1], blackCounts: [0, 0, 0, 6, 6, 2, 12, 0, 0, 0, 0, 0, 1])

    static let clean = ReviewFixture(
        moves: """
            e2e4 e7e5 g1f3 d7d6 d2d4 c8g4 d4e5 g4f3 d1f3 d6e5 f1c4 g8f6 f3b3 d8e7 b1c3 c7c6 c1g5 b7b5 c3b5 c6b5 \
            c4b5 b8d7 e1c1 a8d8 d1d7 d8d7 h1d1 e7e6 b5d7 f6d7 b3b8 d7b8 d1d8
            """,
        sans: """
            e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 \
            Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#
            """,
        finalFEN: "1n1Rkb1r/p4ppp/4q3/4p1B1/4P3/8/PPP2PPP/2K5 b k - 1 17",
        grades: GameGrades(
            gradedPlies: 33, totalPlies: 33,
            evals: [
                20, 20, 25, 30, 40, 60, 55, 120, 110, 160, 150, 170, 160, 220, 200, 260, 250, 300, 260, 420, 400,
                520, 500, 560, 540, 700, 680, 800, 760, 900, 880, 29999, 29999, 30000
            ],
            best: """
            e2e4 e7e5 g1f3 d7d6 d2d4 c8g4 d4e5 g4f3 d1f3 d6e5 f1c4 g8f6 f3b3 d8e7 b1c3 c7c6 c1g5 b7b5 c3b5 c6b5 \
            c4b5 b8d7 e1c1 a8d8 d1d7 d8d7 h1d1 e7e6 b5d7 f6d7 b3b8 d7b8 d1d8
            """,
            judgements: "kkkkkkkkbgbkEbbgEbbbEbbgbbGbEbBFb"),
        whiteCounts: [0, 1, 1, 7, 4, 0, 4, 0, 0, 0, 0, 0, 0], blackCounts: [0, 0, 0, 7, 0, 3, 5, 1, 0, 0, 0, 0, 0])

    /// The key moments of GAME, at plies 32, 36 and 40.
    static let moments: [KeyMoment] = [
        KeyMoment(
            ply: 32, moveLabel: "17.", judgement: .inaccuracy, playedSAN: "b3", bestUCI: "d1c1",
            bestSAN: "Qc1", accept: ["d1c1"], line: "d1c1 c4e3 c1e3"),
        KeyMoment(
            ply: 36, moveLabel: "19.", judgement: .miss, playedSAN: "Qd2", bestUCI: "f1f5",
            bestSAN: "Rxf5", accept: ["f1f5"], line: "f1f5 g3h2 g1h1"),
        KeyMoment(
            ply: 40, moveLabel: "21.", judgement: .blunder, playedSAN: "Bxc6", bestUCI: "c3e2",
            bestSAN: "Ne2", accept: ["c3e2"], line: "c3e2 g3h2 g1h1"),
    ]
}
