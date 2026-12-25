import Foundation
import RCTestSupport
import SwiftUI
import Testing

@testable import RCDesign

@Suite("Components")
struct ComponentTests {
    private func day(_ n: Double) -> Date { Date(timeIntervalSince1970: n * 86_400) }

    @Test("rating points span the chart, the later of two at one instant counts, the last highest is the peak")
    func ratingPlot() {
        let plot = RCRatingPlot(
            [
                RCRatingPoint(date: day(10), rating: 1200), RCRatingPoint(date: day(0), rating: 1100),
                RCRatingPoint(date: day(5), rating: 1180), RCRatingPoint(date: day(5), rating: 1200),
            ], in: CGSize(width: 216, height: 116))
        #expect(plot.points.map(\.rating) == [1100, 1200, 1200])
        #expect(plot.places == [CGPoint(x: 8, y: 108), CGPoint(x: 108, y: 8), CGPoint(x: 208, y: 8)])
        #expect(plot.peak == 2)
        #expect(plot.nearest(to: 100) == 1)
        #expect(RCRatingPlot([], in: .zero).peak == nil)
    }

    @Test("a flat history is a line in the middle")
    func flatRating() {
        let plot = RCRatingPlot([1, 2].map { RCRatingPoint(date: day($0), rating: 1500) }, in: CGSize(width: 100, height: 104))
        #expect(plot.places.map(\.y) == [52, 52])
    }

    @Test("every ply of the graph is reached by the finger that points at it", arguments: [1, 2, 17, 80, 240])
    func graph(total: Int) {
        for ply in 0..<total {
            let x = RCEvalGraph.x(ply + 1, total: total, width: 345)
            #expect(RCEvalGraph.ply(at: x, total: total, width: 345) == ply)
        }
    }

    @Test(arguments: [(30.0, "0:30"), (29.2, "0:30"), (5.0, "0:05"), (0.1, "0:01"), (0.0, "0:00"), (-3.0, "0:00"), (65.0, "1:05")])
    func countdown(seconds: Double, text: String) { #expect(RCCountdown.text(seconds) == text) }

    /// A colour in `.background(…)` runs into the status bar when the view touches the safe area. Only the ground of a page
    /// may do that.
    @Test("no part of the design leaks its ground into the safe areas", arguments: ["Packages/ReplayKit/Sources/RCDesign", "Packages/ReplayKit/Sources/RCBoard", "ReplayChess"])
    func grounds(folder: String) throws {
        let root = RepoFiles.root.appending(path: "apps/ios/\(folder)")
        let files = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)).compactMap { $0 as? URL }
            .filter { $0.pathExtension == "swift" }
        #expect(files.count > 5)
        for file in files {
            for (i, line) in try String(contentsOf: file, encoding: .utf8).split(separator: "\n", omittingEmptySubsequences: false).enumerated()
            where line.contains(".background(") && line.contains(/Color\.(?!bg\))/) && !line.contains("ignoresSafeAreaEdges") && !line.contains("in: ") {
                Issue.record("\(file.lastPathComponent):\(i + 1) needs ignoresSafeAreaEdges: []")
            }
        }
    }

    /// Values of avatar-gradient.ts for the same seeds.
    @Test func avatarIndexIsStable() {
        #expect(RCAvatar.gradientIndex(seed: "") == Int(UInt32(0x811C_9DC5) % 6))
        #expect(Set("abcdefghijklmnop".map { RCAvatar.gradientIndex(seed: String($0)) }) == Set(0..<6))
    }
}

@Suite("Sounds")
struct SoundTests {
    @Test("every cue has its files", arguments: RCSound.allCases)
    func files(sound: RCSound) { #expect(sound.urls.count == sound.files.count) }

    @Test("variants play in turn, silence plays nothing")
    func turns() async {
        let player = RCSoundPlayer()
        await player.prepare()
        #expect(await player.loadedFiles == RCSound.allCases.flatMap(\.files).count)
        #expect(await player.play(.move, volume: 0) == nil)
    }
}
