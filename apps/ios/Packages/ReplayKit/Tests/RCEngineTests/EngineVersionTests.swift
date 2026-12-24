import CRCEngine
import Testing

@testable import RCEngine

@Suite("The C engine is linked")
struct EngineVersionTests {
    @Test func version() { #expect(EngineVersion.current.hasPrefix("chal-")) }

    @Test("it finds a mate in one")
    func search() throws {
        let engine = try #require(rc_engine_new(16))
        defer { rc_engine_free(engine) }
        var lines = [rc_line](repeating: rc_line(), count: 4)
        let n = rc_engine_search(engine, "6k1/5ppp/8/8/8/8/8/K3R3 w - - 0 1", "", 20_000, 0, 1, &lines)
        try #require(n == 1)
        let uci = withUnsafeBytes(of: lines[0].uci) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        #expect(uci == "e1e8")
        #expect(lines[0].has_mate == 1)
        #expect(lines[0].mate == 1)
    }
}
