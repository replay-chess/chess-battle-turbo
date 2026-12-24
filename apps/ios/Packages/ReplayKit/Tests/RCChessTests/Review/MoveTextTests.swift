import Testing

@testable import RCChess

@Suite("Moves in a sentence")
struct MoveTextTests {
    private func moves(_ text: String, pawnMoves: Set<String> = []) -> [String] {
        MoveText.parts(text, pawnMoves: pawnMoves).filter { $0.san != nil }.map(\.text)
    }

    @Test("numbers, captures, castling, promotions and checks", arguments: [
        ("19.Qd2 lets Black play Rxf5.", ["19.Qd2", "Rxf5"]),
        ("After 21…Qxc6 the bishop is gone.", ["21…Qxc6"]),
        ("12.O-O-O keeps the king safe; O-O does not.", ["12.O-O-O", "O-O"]),
        ("exd5 and then e8=Q+ wins.", ["exd5", "e8=Q+"]),
        ("17.b3 was slow.", ["17.b3"]),
        ("The rook on d1 and the square b3 stay weak.", []),
        ("Nbd7, R1e2 and Qh4# are moves.", ["Nbd7", "R1e2", "Qh4#"]),
        ("NATO, Bach5 and Qd22 are not.", []),
    ])
    func finds(_ text: String, _ expected: [String]) {
        #expect(moves(text) == expected)
        #expect(MoveText.parts(text).map(\.text).joined() == text)
    }

    @Test("a square is a move when it was checked as one")
    func pawnMoves() {
        #expect(moves("Black answers b3.", pawnMoves: ["b3"]) == ["b3"])
        #expect(MoveText.parts("Black answers b3.", pawnMoves: ["b3"]).last?.text == ".")
    }

    @Test("a move without its decoration, and its number")
    func bare() {
        #expect(MoveText.bare("19…Rxf5+") == "Rxf5")
        #expect(MoveText.bare("8.O-O-O#") == "O-O-O")
        #expect(MoveText.number(of: "19…Rxf5")?.side == .black)
        #expect(MoveText.number(of: "19...Rxf5")?.side == .black)
        #expect(MoveText.number(of: "19.Rxf5")?.move == 19)
        #expect(MoveText.number(of: "Rxf5") == nil)
    }
}
