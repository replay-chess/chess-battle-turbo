import Testing

@testable import RCChess

@Suite("Engine contract")
struct EngineProtocolTests {
    @Test("a search has one line and no limits until they are set")
    func defaults() {
        let s = EngineSearch(startFEN: "8/8/8/8/8/8/8/8 w - - 0 1")
        #expect(s.moves.isEmpty)
        #expect(s.nodes == nil)
        #expect(s.moveTime == nil)
        #expect(s.multiPV == 1)
    }
}
