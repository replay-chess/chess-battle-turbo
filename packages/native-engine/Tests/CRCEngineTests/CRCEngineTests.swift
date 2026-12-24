import CRCEngine
import Foundation
import Testing

/// The engine through its Swift module, on the Mac and in the iOS simulator or on a phone. The full suite is
/// test/engine_test.c; these tests prove that this build plays the same moves and that the interface works from Swift.
@Suite(.serialized) struct CRCEngineTests {
    static let start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

    /// An engine pointer that may cross threads: `rc_engine_stop` is safe from any of them.
    final class Engine: @unchecked Sendable {
        let pointer = rc_engine_new(16)!
        deinit { rc_engine_free(pointer) }

        func search(_ fen: String, _ moves: String = "", nodes: UInt64 = 0, movetime: Int32 = 0, lines: Int32 = 1) -> [rc_line] {
            var out = [rc_line](repeating: rc_line(), count: 4)
            let n = rc_engine_search(pointer, fen, moves, nodes, movetime, lines, &out)
            return Array(out.prefix(Int(max(0, n))))
        }
    }

    static func uci(_ line: rc_line) -> String {
        withUnsafeBytes(of: line.uci) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }

    @Test func benchSignatureIsTheSameOnEveryPlatform() {
        var nodes: UInt64 = 0
        #expect(rc_engine_bench(&nodes) == RC_BENCH_SIGNATURE)
        #expect(nodes == RC_BENCH_NODES)
    }

    @Test func versionNamesTheEngine() {
        #expect(String(cString: rc_engine_version()).hasPrefix("chal-2.0.0-rc"))
    }

    @Test func perft() {
        let engine = Engine()
        #expect(rc_engine_perft(engine.pointer, Self.start, 4) == 197_281)
        #expect(rc_engine_perft(engine.pointer, "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", 3) == 97_862)
    }

    @Test func linesComeBestFirst() {
        let engine = Engine()
        let lines = engine.search(Self.start, "e2e4 e7e5", nodes: 5000, lines: 4)
        #expect(lines.count == 4)
        #expect(Set(lines.map(Self.uci)).count == 4)
        #expect(zip(lines, lines.dropFirst()).allSatisfy { $0.cp >= $1.cp })
        #expect(rc_engine_last_nodes(engine.pointer) == 5000)
    }

    @Test func mateAndEnd() {
        let engine = Engine()
        let mate = engine.search("6k1/5ppp/8/8/8/8/8/K2R4 w - - 0 1", nodes: 5000)
        #expect(mate.first.map(Self.uci) == "d1d8")
        #expect(mate.first?.has_mate == 1 && mate.first?.mate == 1)
        #expect(engine.search(Self.start, "f2f3 e7e5 g2g4 d8h4", nodes: 100).isEmpty)
        var out = [rc_line](repeating: rc_line(), count: 4)
        #expect(rc_engine_search(engine.pointer, Self.start, "e2e5", 100, 0, 1, &out) == Int32(RC_ERR_MOVES))
    }

    @Test func stopFromAnotherThread() async throws {
        let engine = Engine()
        let clock = ContinuousClock()
        for _ in 0..<20 {
            let search = Task.detached { () -> (Int, ContinuousClock.Instant) in
                let n = engine.search(Self.start).count
                return (n, clock.now)
            }
            try await Task.sleep(for: .milliseconds(20))
            let asked = clock.now
            // A stop that comes before the search has started does nothing, so a host repeats it until the answer.
            let stopper = Task.detached { while !Task.isCancelled { rc_engine_stop(engine.pointer); try? await Task.sleep(for: .milliseconds(1)) } }
            let (lines, ended) = await search.value
            stopper.cancel()
            await stopper.value
            #expect(lines == 1)
            #expect(ended - asked < .milliseconds(50))
        }
    }

    /// Grand Central Dispatch threads have 512 KB of stack; the deepest search must fit in much less.
    @Test func searchFitsASmallStack() {
        let engine = Engine()
        let done = DispatchSemaphore(value: 0)
        let thread = Thread { _ = engine.search(Self.start, movetime: 300, lines: 4); done.signal() }
        thread.stackSize = 128 * 1024
        thread.start()
        #expect(done.wait(timeout: .now() + 20) == .success)
    }
}
